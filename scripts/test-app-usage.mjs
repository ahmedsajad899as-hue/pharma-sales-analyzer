// سجل الدخول والاستخدام — npm run test:app-usage
import assert from 'node:assert/strict';
import { buildSessions, summarizeSessions, parseRange, deviceLabel, provincesOf, strayAreasOf, surveyByUser, geoStates, geoFixNotable, geoOkWorthSaving, geoTried, memberGeo, mainCompanyOf } from '../server/modules/app-usage/app-usage.logic.js';
import { IRAQ_PROVINCES } from '../server/lib/provinces.js';
import { searchUsers } from '../src/lib/appUsageSearch.ts';
import { requestMeta } from '../server/lib/activityLogger.js';

const row = (hm, action, o = {}) => ({ action, module: 'app', details: null, deviceId: null, userAgent: null, ipAddress: null, createdAt: new Date(`2026-12-27T${hm}:00Z`), ...o });
const A = { deviceId: 'A', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5) AppleWebKit/605.1 Version/18.5 Mobile Safari/604.1', ipAddress: '1.1.1.1' };
const beat = (hm, page, o = A) => row(hm, 'heartbeat', { module: page, details: '60', ...o });

// جلستان يفصلهما أكثر من 30 دقيقة، والترتيب الداخل عشوائي
let s = buildSessions([beat('09:00', 'reports'), beat('08:01', 'home'), row('08:00', 'login', { details: 'دخول سريع باختيار الاسم — x' }), beat('08:20', 'reports'), row('08:10', 'page_view', { module: 'reports', ...A })]);
assert.equal(s.length, 2);
assert.equal(s[0].start, '2026-12-27T09:00:00.000Z');
assert.equal(s[1].login, 'quick');           // صف الدخول بلا جهاز انضم لجلسة الجهاز نفسه
assert.equal(s[1].deviceId, 'A');
assert.equal(s[1].minutes, 2);
assert.equal(s[1].device, 'آيفون · سفاري');
assert.deepEqual(s[1].pages.find(p => p.page === 'reports'), { page: 'reports', minutes: 1, views: 1 });

// جهازان في الوقت نفسه = جلستان
s = buildSessions([beat('08:00', 'home'), beat('08:01', 'home', { deviceId: 'B' }), beat('08:02', 'home')]);
assert.equal(s.length, 2);
assert.equal(summarizeSessions(s).devices, 2);
assert.equal(summarizeSessions(s).minutes, 3);

// السوبر أدمن داخل الحساب، والمحاولة المرفوضة: ليسا دخولاً
assert.equal(buildSessions([row('08:00', 'SA POST /api/x'), row('08:01', 'quick_login_blocked')]).length, 0);

// العمليات: الحفظ يُعد، والتفاصيل JSON لا تُعرض خاماً
s = buildSessions([row('08:00', 'PUT /api/items/3', { module: 'items', details: '#3' }), row('08:01', 'member_create', { details: '{"repName":"علي"}' }), row('08:02', 'x', { details: '{bad' })]);
assert.deepEqual(s[0].ops.map(o => [o.action, o.details]), [['PUT', '#3'], ['member_create', 'علي'], ['x', null]]);

// أيام بغداد
const r = parseRange('2026-12-27', '2026-12-27');
assert.equal(r.start.toISOString(), '2026-12-26T21:00:00.000Z');
assert.equal(r.end.toISOString(), '2026-12-27T21:00:00.000Z');
assert.equal(parseRange('x', "2026-13-45", new Date('2026-12-27T22:00:00Z')).to, '2026-12-28');
assert.equal((d => (d.end - d.start) / 864e5)(parseRange('2020-01-01', '2026-12-27')), 92);

assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), 'أندرويد SM-S918B · كروم');
assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), 'أندرويد · كروم');
assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537 Edg/131'), 'كمبيوتر ويندوز · إيدج');
assert.equal(deviceLabel(null), null);

// المحافظة: التعيين الصريح يغلب المشتق من المناطق
const area = n => ({ area: { province: n && { name: n } } });
assert.deepEqual(provincesOf({ provinceAssignments: [{ province: { name: 'بابل' } }], areaAssignments: [area('بغداد')] }), ['بابل']);
assert.deepEqual(provincesOf({ areaAssignments: [area('بغداد'), area('بغداد'), area(null)] }), ['بغداد']);
// راية «كل المحافظات» تغلب التعيين اليدوي القديم؛ والمدير تُضم محافظات مناطقه
const old = { role: 'company_manager', provinceAssignments: [{ province: { name: 'بغداد' } }, { province: { name: 'بابل' } }] };
assert.equal(provincesOf({ ...old, permissions: '{"autoAllAreas":true}' }).length, IRAQ_PROVINCES.length);
assert.deepEqual(provincesOf({ ...old, areaAssignments: [area('النجف'), area('بابل')] }), ['بغداد', 'بابل', 'النجف']);
// مندوب بغداد بمنطقة شاردة في بابل يبقى بغداد، وتُذكر المنطقة في تفاصيله
const at2 = (name, p) => ({ area: { name, province: { name: p } } });
const bgd = { role: 'scientific_rep', areaAssignments: [at2('المنصور', 'بغداد'), at2('اليرموك', 'بغداد'), at2('المسيب', 'بابل')] };
assert.deepEqual(provincesOf(bgd), ['بغداد']);
assert.deepEqual(strayAreasOf(bgd), [{ name: 'المسيب', province: 'بابل' }]);
assert.deepEqual(provincesOf({ ...bgd, role: 'team_leader', provinceAssignments: [{ province: { name: 'بابل' } }], subProvinceAssignments: [{ subProvince: { province: { name: 'بغداد' }, _count: { areas: 60 } } }] }), ['بغداد']);
assert.deepEqual(provincesOf({ ...bgd, provinceRepAssignments: [{ team: { province: { name: 'بابل' } } }] }), ['بابل'], 'الفريق يغلب المناطق');
assert.deepEqual(provincesOf({ role: 'team_leader', provinceAssignments: [{ province: { name: 'واسط' } }, { province: { name: 'ميسان' } }] }), ['واسط', 'ميسان']);
const g = (userId, kind, n, d) => ({ userId, kind, _count: { _all: n }, _max: { createdAt: new Date(d) } });
assert.deepEqual(surveyByUser([g(1, 'doctor', 5, '2026-12-01'), g(1, 'pharmacy', 3, '2026-12-05')], [g(1, 'pharmacy', 2, '2026-12-05')]).get(1),
  { doctors: 5, pharmacies: 3, newDoctors: 0, newPharmacies: 2, lastAt: new Date('2026-12-05') });

// الموقع: فشل متكرر ثم نجاح = تصلّح؛ فشل جديد بعده = متعطل من جديد
const geo = (hm, action, details = null) => ({ userId: 1, action, details, createdAt: new Date(`2026-12-27T${hm}:00Z`) });
let st = geoStates([geo('08:05', 'geo_fail', 'denied'), geo('08:00', 'geo_fail', 'denied')]).get(1);
assert.deepEqual([st.failing, st.tries, st.since.toISOString()], [true, 2, '2026-12-27T08:00:00.000Z']);
st = geoStates([geo('08:00', 'geo_fail', 'denied'), geo('08:02', 'geo_ok')]).get(1);
assert.ok(!st.failing && geoFixNotable(st));
assert.ok(!geoFixNotable(geoStates([geo('08:00', 'geo_fail', 'accuracy'), geo('08:02', 'geo_ok')]).get(1)), 'إشارة ضعفت لحظة');
assert.ok(geoFixNotable(geoStates([geo('08:00', 'geo_fail', 'timeout'), geo('08:30', 'geo_ok')]).get(1)));
assert.equal(geoStates([geo('08:00', 'geo_fail', 'denied'), geo('08:02', 'geo_ok'), geo('09:00', 'geo_fail', 'timeout')]).get(1).tries, 1);
assert.equal(geoStates([geo('08:00', 'geo_ok')]).size, 0);
assert.equal(buildSessions([geo('08:00', 'geo_fail', 'denied')])[0].opsCount, 0);

// النجاح يُحفظ: الأول، وبعد فشل، ومرة لكل يوم بغداد
const at = new Date('2026-12-27T20:00:00Z');
assert.ok(geoOkWorthSaving(null, at) && geoOkWorthSaving(geo('19:00', 'geo_fail'), at));
assert.ok(!geoOkWorthSaving(geo('19:00', 'geo_ok'), at));
assert.ok(geoOkWorthSaving(geo('19:00', 'geo_ok'), new Date('2026-12-27T21:30:00Z')), 'بعد منتصف ليل بغداد');
// من جرّب تحديد موقعه ومن لم يجرّب
const rep = { role: 'scientific_rep', surveyOn: true };
assert.equal(geoTried(rep), 'never');
assert.equal(geoTried({ ...rep, geo: { failing: true } }), 'tried');
assert.equal(geoTried({ ...rep, okAt: at }), 'ok');
assert.equal(geoTried({ ...rep, hasEntry: true }), 'ok');
assert.equal(geoTried({ ...rep, surveyOn: false }), null);
assert.equal(geoTried({ role: 'company_manager', surveyOn: true }), null);

assert.equal(memberGeo({ failing: true, lastAt: at, reason: 'denied' }, 'ok', at).geo, 'failing', 'نجح سابقاً وتعطل الآن');
assert.equal(memberGeo({ failing: false, fixedAt: at }, 'tried', undefined).geo, 'ok');
assert.deepEqual(memberGeo(undefined, 'never', undefined), { geo: 'never', geoAt: null, geoReason: null });
assert.equal(memberGeo(undefined, null, undefined).geo, null);

const m = requestMeta({ headers: { 'x-forwarded-for': '5.5.5.5, 10.0.0.1', 'user-agent': 'u'.repeat(999) }, body: { deviceId: { $ne: 1 } } });
assert.deepEqual([m.ipAddress, m.userAgent.length, m.deviceId], ['5.5.5.5', 300, null]);
// البحث: محافظة ⇒ مندوبون وقادة فرق فقط؛ شركة رئيسية ⇒ بغداد فقط
assert.equal(mainCompanyOf({ companyAssignments: [{ isPrimary: false, company: { name: 'A' } }, { isPrimary: true, company: { name: 'B' } }] }), 'B');
assert.equal(mainCompanyOf({ companyAssignments: [{ isPrimary: false, company: { name: 'A' } }, { isPrimary: false, company: { name: 'B' } }] }), null);
const U = (name, role, provinces, mainCompany = null, companies = mainCompany ? [mainCompany] : []) => ({ name, username: name, phone: null, role, repKind: null, provinces, mainCompany, companies });
const people = [
  U('حيدر', 'scientific_rep', ['بابل'], 'Humanis'), U('زيد', 'team_leader', ['بابل', 'بغداد'], 'Humanis'), U('مدير', 'company_manager', ['بابل'], 'Humanis'),
  U('علي', 'scientific_rep', ['بغداد'], 'Humanis'), U('سيف', 'scientific_rep', ['بغداد'], 'Orion Pharma', ['Orion Pharma', 'Humanis']),
  U('أحمد القائم', 'scientific_rep', ['ذي قار']), U('orit', 'company_manager', ['بغداد']),
  { ...U('مروان', 'scientific_rep', ['بابل', 'بغداد'], 'Humanis'), repKind: 'pharmacy' }, U('yahya', 'company_manager', ['البصرة', 'بابل', 'واسط']), U('عباس', 'scientific_rep', ['البصرة']), U('تجاري', 'commercial_rep', ['كركوك']),
];
const find = q => { const r = searchUsers(people, q, IRAQ_PROVINCES, u => u.role); return [r.users.map(u => u.name).join(','), !!r.scope]; };
assert.deepEqual(find('بابل'), ['حيدر,زيد', true]);
assert.deepEqual(find('محافظة الحلة'), ['حيدر,زيد', true]);
assert.deepEqual(find('البصر'), ['عباس', true], 'كلمة ناقصة: بلا مدراء');
assert.deepEqual(find('بص'), ['عباس', true], 'حرفان يكفيان');
assert.deepEqual(find('كركوك'), ['', true], 'المندوب التجاري لا يظهر بالمحافظة');
assert.deepEqual(find('مروان'), ['مروان', false]);
assert.deepEqual(find('yahya'), ['yahya', false]);
assert.deepEqual(find('ذي قار'), ['أحمد القائم', true]);
assert.deepEqual(find('الناصريه'), ['أحمد القائم', true]);
assert.deepEqual(find('humanis'), ['زيد,علي', true]);
assert.deepEqual(find('شركة human'), ['زيد,علي', true]);
assert.deepEqual(find('humanis بابل'), ['حيدر,زيد', true]);
assert.deepEqual(find('pharma'), ['سيف', true]);
assert.deepEqual(find('ori'), ['سيف,orit', false], 'جزء يطابق اسم شخص: بحث عادي');
assert.deepEqual(find('حيدر بابل'), ['حيدر', true]);
assert.deepEqual(find('احمد القائم'), ['أحمد القائم', false]);
assert.deepEqual(find('مدير'), ['مدير', false]);
assert.equal(find('')[0].split(',').length, people.length);
console.log('app-usage: OK');
process.exit(0);
