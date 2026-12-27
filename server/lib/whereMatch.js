// ════════════════════════════════════════════════════════════════════════════
// whereMatch — يطبّق شرط Prisma نفسه على صفوف محمَّلة في الذاكرة.
//
// خريطة المحافظات كانت تستعلم جدول المبيعات مرة لكل مندوب (~113). الآن تُجلب صفوف ميركاتو مرة
// واحدة ويُطبَّق على كل صف **الشرط نفسه** الذي كان يُرسل للقاعدة — لا نسخة ثانية من القواعد.
//
// منطق ثلاثي كـSQL: مقارنة NULL نتيجتها مجهولة (null) لا false، و NOT(مجهول) مجهول، ولا يمرّ
// إلا true. معامل غير مدعوم يرمي خطأ فيرجع المستدعي لاستعلام القاعدة.
// ════════════════════════════════════════════════════════════════════════════

const list = (v) => (Array.isArray(v) ? v : [v]);
const cmp = (v) => (v instanceof Date ? v.getTime() : v);

function and(fns) {
  return (row) => {
    let unknown = false;
    for (const f of fns) { const r = f(row); if (r === false) return false; if (r === null) unknown = true; }
    return unknown ? null : true;
  };
}
function or(fns) {
  return (row) => {
    let unknown = false;
    for (const f of fns) { const r = f(row); if (r === true) return true; if (r === null) unknown = true; }
    return unknown ? null : false;
  };
}
const not = (fn) => (row) => { const r = fn(row); return r === null ? null : !r; };

function field(name, cond) {
  if (cond === null) return (row) => row[name] == null;
  if (typeof cond !== 'object' || cond instanceof Date) {
    const want = cmp(cond);
    return (row) => (row[name] == null ? null : cmp(row[name]) === want);
  }
  // القاعدة تكتب in:[] كـ«1=0»: خطأ حتى للقيمة الفارغة، لا مجهول.
  if (Array.isArray(cond.in) && !cond.in.length) return () => false;
  const tests = [];
  for (const [op, arg] of Object.entries(cond)) {
    if (arg === undefined || op === 'mode') continue;
    if (op === 'in' && Array.isArray(arg) && !arg.includes(null)) {
      const set = new Set(arg);
      tests.push(v => set.has(v));
    } else if (['gte', 'gt', 'lte', 'lt'].includes(op) && arg !== null) {
      const at = cmp(arg);
      if (typeof at !== 'number') throw new Error(`whereMatch: ${name}.${op} غير رقمي`);
      tests.push({ gte: v => cmp(v) >= at, gt: v => cmp(v) > at, lte: v => cmp(v) <= at, lt: v => cmp(v) < at }[op]);
    } else if (op === 'contains' && cond.mode === 'insensitive' && !/[%_\\]/.test(arg)) {
      const needle = arg.toLowerCase();
      tests.push(v => String(v).toLowerCase().includes(needle));
    } else throw new Error(`whereMatch: معامل غير مدعوم ${name}.${op}`);
  }
  return (row) => { const v = row[name]; if (v == null) return tests.length ? null : true; return tests.every(t => t(v)); };
}

function build(where) {
  const parts = [];
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === 'AND') parts.push(and(list(cond).map(build)));
    else if (key === 'OR') parts.push(or(cond.map(build)));
    else if (key === 'NOT') parts.push(and(list(cond).map(c => not(build(c)))));
    else parts.push(field(key, cond));
  }
  return parts.length === 1 ? parts[0] : and(parts);
}

/** @returns {(row:object)=>boolean} */
export function compileWhere(where) {
  const fn = build(where);
  return (row) => fn(row) === true;
}
