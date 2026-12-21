// تصدير نتائج «اسأل بياناتك»: إكسل وصورة من الجدول المعروض نفسه — بلا إعادة حساب،
// فالملف والشاشة لا يفترقان أبداً.

export interface AskColumn { key: string; label: string; type: 'text' | 'number' | 'date' | 'status' }
export type AskCell = string | number | null;
export interface AskSection {
  title: string; columns: AskColumn[]; rows: AskCell[][]; totals: AskCell[] | null;
  totalRows: number; basis: string[]; text: string;
}

export const fmtCell = (v: AskCell) => (typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v ?? '');
const safeName = (s: string) => s.replace(/[\\/:*?"<>|[\]]/g, ' ').replace(/\s+/g, ' ').trim();

function save(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

export async function exportExcel(title: string, sections: AskSection[]) {
  const XLSX = await import('xlsx-js-style');
  const wb = XLSX.utils.book_new();
  wb.Workbook = { Views: [{ RTL: true }] };
  const line = { style: 'thin', color: { rgb: 'D5DCE6' } };
  const border = { top: line, bottom: line, left: line, right: line };
  const used = new Set<string>();
  for (const s of sections) {
    const nCols = s.columns.length;
    // العنوان ثم سطر الأساس (الفترة/المصدر) ثم الترويسة
    const aoa: AskCell[][] = [[s.title], [s.basis.join(' | ')], s.columns.map(c => c.label), ...s.rows];
    if (s.totals) aoa.push(s.totals);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = nCols > 1 ? [0, 1].map(r => ({ s: { r, c: 0 }, e: { r, c: nCols - 1 } })) : [];
    ws['!cols'] = s.columns.map((c, i) => {
      let w = c.label.length;
      for (const r of s.rows.slice(0, 400)) w = Math.max(w, String(fmtCell(r[i])).length);
      return { wch: Math.min(45, w + 4) };
    });
    ws['!rows'] = [{ hpt: 24 }, { hpt: 32 }, { hpt: 22 }];
    if (s.rows.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 2, c: 0 }, e: { r: 2 + s.rows.length, c: nCols - 1 } }) };
    aoa.forEach((row, r) => {
      const total = !!s.totals && r === aoa.length - 1;
      for (let c = 0; c < nCols; c++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (!ws[ref]) { if (r < 2) continue; ws[ref] = { t: 's', v: '' }; }
        const cell = ws[ref];
        if (r === 0) cell.s = { font: { bold: true, sz: 14, color: { rgb: '0F1E35' } }, alignment: { horizontal: 'right', vertical: 'center' } };
        else if (r === 1) cell.s = { font: { sz: 9, color: { rgb: '5A6A8A' } }, alignment: { horizontal: 'right', vertical: 'top', wrapText: true } };
        else if (r === 2) cell.s = { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: '0F1E35' } }, border, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } };
        else {
          const no = s.columns[c].type === 'status' && row[c] === 'لا';
          cell.s = {
            border, font: { bold: total || no, ...(no ? { color: { rgb: 'DC2626' } } : {}) },
            alignment: { horizontal: s.columns[c].type === 'text' ? 'right' : 'center', vertical: 'center' },
            ...(total ? { fill: { fgColor: { rgb: 'EBF0FC' } } } : {}),
          };
          if (typeof row[c] === 'number') cell.z = Number.isInteger(row[c]) ? '#,##0' : '#,##0.00';
        }
      }
    });
    const base = safeName(s.title).slice(0, 28) || 'ورقة';
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base.slice(0, 27)} ${i}`;
    used.add(name);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  save(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${safeName(title) || 'بيانات'}.xlsx`);
}

const IMG_ROWS = 60;
const FONT = 'Tahoma, Arial, sans-serif';

/** جدول ← صور PNG. يُرسم على canvas مباشرة: المتصفح يشكّل الحروف العربية بنفسه. */
export async function renderImages(s: AskSection): Promise<Blob[]> {
  const chunks: AskCell[][][] = [];
  for (let i = 0; i < Math.max(1, s.rows.length) && chunks.length < 10; i += IMG_ROWS) chunks.push(s.rows.slice(i, i + IMG_ROWS));
  const S = 2, PAD = 18, ROW = 30, HEAD = 36;
  const m = document.createElement('canvas').getContext('2d')!;
  const widths = s.columns.map((c, i) => {
    m.font = `bold 13px ${FONT}`;
    let w = Math.max(m.measureText(c.label).width, s.totals ? m.measureText(String(fmtCell(s.totals[i]))).width : 0);
    m.font = `13px ${FONT}`;
    for (const r of s.rows.slice(0, IMG_ROWS * 10)) w = Math.max(w, m.measureText(String(fmtCell(r[i]))).width);
    return Math.min(300, Math.ceil(w) + 22);
  });
  const tableW = widths.reduce((a, b) => a + b, 0);
  const W = Math.max(tableW, 420) + PAD * 2;
  // سطر الأساس يلتفّ على عرض الجدول
  m.font = `11px ${FONT}`;
  const notes: string[] = [];
  for (const b of s.basis) {
    const last = notes[notes.length - 1];
    if (last && m.measureText(`${last} | ${b}`).width < W - PAD * 2) notes[notes.length - 1] = `${last} | ${b}`;
    else notes.push(b);
  }
  const top = PAD + 28 + notes.length * 17 + 8;

  const out: Blob[] = [];
  for (let p = 0; p < chunks.length; p++) {
    const rows = chunks[p];
    const totals = p === chunks.length - 1 ? s.totals : null;
    const H = top + HEAD + (rows.length + (totals ? 1 : 0)) * ROW + PAD;
    const cv = document.createElement('canvas');
    cv.width = W * S; cv.height = H * S;
    const g = cv.getContext('2d')!;
    g.scale(S, S);
    g.direction = 'rtl'; g.textBaseline = 'middle';
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
    g.textAlign = 'right';
    g.fillStyle = '#0f1e35'; g.font = `bold 17px ${FONT}`;
    g.fillText(chunks.length > 1 ? `${s.title} (${p + 1}/${chunks.length})` : s.title, W - PAD, PAD + 10, W - PAD * 2);
    g.fillStyle = '#5a6a8a'; g.font = `11px ${FONT}`;
    notes.forEach((n, i) => g.fillText(n, W - PAD, PAD + 34 + i * 17, W - PAD * 2));

    const drawRow = (cells: AskCell[], y: number, h: number, bg: string, color: string, bold: boolean) => {
      g.fillStyle = bg; g.fillRect(W - PAD - tableW, y, tableW, h);
      let x = W - PAD;
      cells.forEach((v, i) => {
        const w = widths[i], text = s.columns[i].type === 'text' && color !== '#ffffff';
        g.strokeStyle = '#dde3ef'; g.strokeRect(x - w, y, w, h);
        g.fillStyle = v === 'لا' && s.columns[i].type === 'status' ? '#dc2626' : color;
        g.font = `${bold ? 'bold ' : ''}13px ${FONT}`;
        g.textAlign = text ? 'right' : 'center';
        g.fillText(String(fmtCell(v)), text ? x - 9 : x - w / 2, y + h / 2 + 1, w - 14);
        x -= w;
      });
    };
    drawRow(s.columns.map(c => c.label), top, HEAD, '#0f1e35', '#ffffff', true);
    rows.forEach((r, i) => drawRow(r, top + HEAD + i * ROW, ROW, i % 2 ? '#f6f8fc' : '#ffffff', '#1a2332', false));
    if (totals) drawRow(totals, top + HEAD + rows.length * ROW, ROW, '#ebf0fc', '#0f1e35', true);
    const blob = await new Promise<Blob | null>(res => cv.toBlob(res, 'image/png'));
    if (blob) out.push(blob);
  }
  return out;
}

export function downloadImages(title: string, blobs: Blob[]) {
  blobs.forEach((b, i) => setTimeout(() => save(b, `${safeName(title) || 'صورة'}${blobs.length > 1 ? ` ${i + 1}` : ''}.png`), i * 350));
}
