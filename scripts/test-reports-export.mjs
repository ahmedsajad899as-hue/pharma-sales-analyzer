// تصدير Reports من دوفايد يُقرأ كصيغة المهام. تشغيل: node scripts/test-reports-export.mjs [ملف.xlsx ...]
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { reportsExportToTaskRows, extractCrmRows, buildTaskNotesMap } from '../server/modules/doctors/doctor-visits-import.js';

const base = { task_id: 1, rep_name: 'مندوب تجريبي / شركة / بابل', client: 'عيادة الدكتورة سارة تجريبي / انف - المسيب', client_city: 'babil', client_address: 'المسيب', client_cat: 'دكتور', client_subcat: 'انف واذن وحنجرة', associated_client: 'صيدلية الغروب', status: 'Completed', created: '2026-12-31 18:33:10', general_notes: 'View notes (1)' };
const rows = [
  { ...base, product_name: 'Itemone   spray', reason: 'Follow Up', outcome: 'Interested' },
  { ...base, product_name: 'Itemtwo', reason: 'Detailing Item', outcome: 'Not Interested' },
  { ...base, task_id: 2, client: 'صيدلية الولاية', client_cat: 'صيدلية', client_subcat: '', product_name: 'Itemone', reason: 'Follow Up', outcome: '' },
];
const run = (r, notes) => { const t = reportsExportToTaskRows(r); return { t, ...extractCrmRows({ rows: t, headers: Object.keys(t[0]), repByKey: new Map(), allAreas: [], taskNotesMap: notes }) }; };
const { doctorRows, pharmacyRows } = run(rows, new Map([['1', []], ['2', []]]));
assert.equal(doctorRows.length, 1);
assert.equal(pharmacyRows.length, 1);
const d = doctorRows[0];
assert.match(d.doctorName, /سارة تجريبي/);
assert.equal(d.repName, 'مندوب تجريبي');
assert.equal(d.specialty, 'انف واذن وحنجرة');
assert.equal(d.rawAreaText, 'المسيب');
assert.equal(d.clientCity, 'babil');
assert.equal(d.pharmacyName, 'صيدلية الغروب');
assert.equal(d.itemName, 'Itemone spray');
assert.equal(d.feedback, 'interested');
assert.match(d.notes, /Itemtwo \(Not Interested\)/);
assert.equal(d.date, '2026-12-31');
assert.equal(reportsExportToTaskRows([{ id: 1, 'task-to': 'x', client: 'y', 'client-category': 'دكتور' }]), null);

for (const f of process.argv.slice(2)) {
  const wb = XLSX.readFile(f);
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  const o = run(raw, buildTaskNotesMap(wb));
  const count = (l, k) => l.reduce((m, r) => ({ ...m, [r[k]]: (m[r[k]] ?? 0) + 1 }), {});
  console.log(f, { raw: raw.length, tasks: o.t.length, doctors: o.doctorRows.length, pharmacies: o.pharmacyRows.length,
    noRep: o.doctorRows.filter(r => !r.repName).length, noDate: o.doctorRows.filter(r => !r.date).length, noItem: o.doctorRows.filter(r => !r.itemName).length,
    outcomes: count(raw, 'outcome'), status: count(raw, 'status'), cats: count(raw, 'client_cat'), dates: count(o.doctorRows, 'date') });
  console.log(o.doctorRows.slice(0, 4).map(r => [r.repName, r.doctorName, r.itemName, r.feedback, r.date, r.time, r.notes]));
  console.log('leftover notes:', o.doctorRows.filter(r => /updated|Unset|->/.test(r.notes)).slice(0, 5).map(r => r.notes));
}
console.log('OK');
process.exit(0);
