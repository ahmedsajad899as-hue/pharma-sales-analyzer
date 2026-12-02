// اختبار «ستوك المكتب»: قراءة الملف + حساب الرصيد. node scripts/test-office-stock.mjs
import XLSX from 'xlsx';
import { parseOfficeStockBuffer, computeOfficeStock, detectExtraQtyKeys, extraQtyOf, companyLabel, dateFromFileName } from '../server/lib/officeStock.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error('✗', m); } };

// ── الملف: «رقم المادة» كود الشركة، لا اسم الدواء ──
const ws = XLSX.utils.aoa_to_sheet([
  ['رقم المادة', 'المادة', 'Price1 ID', 'Price2 ID', 'BatchNo', 'الكمية', 'تاريخ الانتهاء'],
  ['ALBALSAMIRAQIN/A', 'Moxibillin 125mg/5ml', 1200, 1320, 28, 100, 46661],
  ['ALBALSAMIRAQIN/A', 'Moxibillin 125mg/5ml', 1200, 1320, 24, 50, 46508],
  ['OselTurkeySA', 'Adrenaline 1mg/1ml', 13528, 14317, 'B1', 10, 46631],
  ['', '', '', '', '', '', ''],
]);
const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
const { lines, columns } = parseOfficeStockBuffer(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
ok(columns.item === 'المادة' && columns.company === 'رقم المادة', 'column detection ' + JSON.stringify(columns));
ok(lines.length === 3, 'line count ' + lines.length);
ok(lines[0].expiryDate.toISOString().slice(0, 10) === '2027-10-01', 'excel serial expiry ' + lines[0].expiryDate?.toISOString());
ok(lines[2].batchNo === 'B1' && lines[0].batchNo === '28', 'batch as text');
ok(companyLabel('OselTurkeySA') === 'Osel' && companyLabel('OselTurkeyN/A') === 'Osel', 'SA suffix → Osel: ' + companyLabel('OselTurkeySA'));
ok(companyLabel('C TItalyN/A') === 'C T', 'C T');
ok(dateFromFileName('STOCK 2-12-2026 DR X.xlsx')?.toISOString().slice(0, 10) === '2026-12-02', 'date from filename');

// ── الحساب: مبيع + فري (قيمة صفر) + عمود بونص + إرجاع ──
const keys = detectExtraQtyKeys([{ 'الكمية': 5, 'كمية البونص': 2, 'سعر البونص': 900, 'نوع البونص': 'x' }]);
ok(keys.length === 1 && keys[0] === 'كمية البونص', 'bonus column detection ' + JSON.stringify(keys));
ok(extraQtyOf({ 'كمية البونص': '3' }, keys) === 3, 'extra qty');

const moves = [
  { itemId: null, itemName: 'Moxibillin 125mg/5ml', recordType: 'sale', quantity: 40, extraQty: 4, totalValue: 48000, saleDate: new Date('2026-12-03') },
  { itemId: null, itemName: 'moxibillin 125mg/5ml', recordType: 'sale', quantity: 6, extraQty: 0, totalValue: 0, saleDate: new Date('2026-12-04') }, // تعويض/فري
  { itemId: null, itemName: 'Moxibillin 125mg/5ml', recordType: 'return', quantity: 10, extraQty: 0, totalValue: 12000, saleDate: new Date('2026-12-05') },
  { itemId: 77, itemName: 'Adrenalin', recordType: 'sale', quantity: 12, extraQty: 0, totalValue: 1000, saleDate: new Date('2026-12-04') },
  { itemId: 99, itemName: 'Unknown X', recordType: 'sale', quantity: 3, extraQty: 0, totalValue: 10, saleDate: new Date('2026-12-04') },
];
const lines2 = lines.map((l) => ({ ...l, itemId: l.itemName.startsWith('Adrenaline') ? 77 : null }));
const r = computeOfficeStock({ lines: lines2, moves, movementFrom: new Date('2026-12-03'), now: new Date('2026-12-12') });
const mox = r.items.find((i) => i.itemName.startsWith('Moxibillin'));
ok(mox.stockQty === 150, 'stock 150');
ok(mox.sold === 40 && mox.free === 10 && mox.returned === 10, `sold/free/returned ${mox.sold}/${mox.free}/${mox.returned}`);
ok(mox.current === 150 - 50 + 10, 'current ' + mox.current);
// FEFO: الوجبة 24 (انتهاء أقرب) تُسحب أولاً — صافي 40 من 50
const b24 = mox.batches.find((b) => b.batchNo === '24');
ok(b24.remaining === 10 && mox.batches.find((b) => b.batchNo === '28').remaining === 100, 'FEFO ' + JSON.stringify(mox.batches));
ok(r.elapsedDays === 10 && mox.avgDaily === 5 && mox.coverDays === 22, `velocity ${r.elapsedDays} ${mox.avgDaily} ${mox.coverDays}`);
const adr = r.items.find((i) => i.company === 'Osel');
ok(adr && adr.sold === 12 && adr.current === -2 && adr.status === 'out', 'itemId match + out of stock ' + JSON.stringify(adr && { s: adr.sold, c: adr.current, st: adr.status }));
ok(r.unmatched.length === 1 && r.unmatched[0].itemName === 'Unknown X', 'unmatched');
ok(r.totals.stockQty === 160 && r.totals.out === 1, 'totals');

console.log(`office-stock: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
