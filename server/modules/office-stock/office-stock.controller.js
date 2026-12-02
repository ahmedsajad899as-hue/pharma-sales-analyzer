// ════════════════════════════════════════════════════════════════════════════
// office-stock.controller — «ستوك المكتب» (ميزة اشتراك office_stock: مخفية حتى
// يفعّلها السوبر أدمن للحساب من «المميزات»).
// ════════════════════════════════════════════════════════════════════════════

import { userFeatureOn } from '../../lib/userFeatures.js';
import { parseOfficeStockBuffer, dateFromFileName, parseCellDate, companyLabel } from '../../lib/officeStock.js';
import * as service from './office-stock.service.js';

export const FEATURE_KEY = 'office_stock';
const DAY = 86400000;

async function viewer(req, res) {
  const u = await service.loadViewer(req.user.id);
  if (!u || !u.isActive || !userFeatureOn(u, FEATURE_KEY, { optIn: true })) {
    res.status(403).json({ error: 'صفحة ستوك المكتب غير مفعّلة لحسابك.' });
    return null;
  }
  return u;
}

const toDate = (v) => {
  if (!v) return null;
  const d = parseCellDate(String(v));
  return d && !isNaN(d) ? d : null;
};
const fileIdsOf = (q) => (q == null ? null : String(q).split(',').map(Number).filter(Boolean));

export async function overview(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    const data = await service.buildOverview(u, {
      snapshotId: req.query.snapshotId ? Number(req.query.snapshotId) : null,
      fileIds: fileIdsOf(req.query.fileIds),
    });
    res.json({ success: true, data });
  } catch (e) { console.error('[office-stock] overview', e); res.status(500).json({ error: e.message }); }
}

export async function itemDetail(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    const data = await service.itemMovements(u, {
      snapshotId: req.query.snapshotId ? Number(req.query.snapshotId) : null,
      itemKey: String(req.query.key || ''),
      fileIds: fileIdsOf(req.query.fileIds),
    });
    if (!data) return res.status(404).json({ error: 'الايتم غير موجود في هذا الجرد' });
    res.json({ success: true, data });
  } catch (e) { console.error('[office-stock] item', e); res.status(500).json({ error: e.message }); }
}

/** قراءة الملف فقط — معاينة قبل الحفظ. */
export async function extract(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    if (!req.file) return res.status(400).json({ error: 'لم يُرفع ملف' });
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const { lines, skipped, columns } = parseOfficeStockBuffer(req.file.buffer);
    if (!lines.length) return res.status(400).json({ error: 'لم يُعثر على أعمدة «المادة» و«الكمية» في الملف' });
    const stockDate = dateFromFileName(name) || new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()));
    const companies = new Map();
    for (const l of lines) {
      const c = companyLabel(l.companyCode);
      const x = companies.get(c) || { name: c, items: new Set(), qty: 0 };
      x.items.add(l.itemKey); x.qty += l.quantity; companies.set(c, x);
    }
    res.json({
      success: true,
      data: {
        fileName: name, columns, skipped, lines,
        stockDate: stockDate.toISOString().slice(0, 10),
        movementFrom: new Date(stockDate.getTime() + DAY).toISOString().slice(0, 10),
        summary: {
          lines: lines.length,
          items: new Set(lines.map((l) => l.itemKey)).size,
          totalQty: lines.reduce((s, l) => s + l.quantity, 0),
          companies: [...companies.values()].map((c) => ({ name: c.name, items: c.items.size, qty: c.qty })).sort((a, b) => b.qty - a.qty),
          noExpiry: lines.filter((l) => !l.expiryDate).length,
        },
      },
    });
  } catch (e) { console.error('[office-stock] extract', e); res.status(400).json({ error: 'تعذّرت قراءة الملف: ' + e.message }); }
}

export async function commit(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    const { fileName, lines, note } = req.body || {};
    const stockDate = toDate(req.body?.stockDate);
    const movementFrom = toDate(req.body?.movementFrom) || (stockDate && new Date(stockDate.getTime() + DAY));
    if (!Array.isArray(lines) || !lines.length) return res.status(400).json({ error: 'لا توجد أسطر للحفظ' });
    if (lines.length > 20000) return res.status(400).json({ error: 'الملف أكبر من المسموح (20,000 سطر)' });
    if (!stockDate) return res.status(400).json({ error: 'تاريخ الجرد غير صالح' });
    const clean = lines
      .filter((l) => l && String(l.itemName || '').trim())
      .map((l) => ({ ...l, expiryDate: l.expiryDate ? new Date(l.expiryDate) : null }));
    const r = await service.createSnapshot(u, { fileName, stockDate, movementFrom, note, lines: clean });
    res.json({ success: true, data: r });
  } catch (e) { console.error('[office-stock] commit', e); res.status(500).json({ error: e.message }); }
}

export async function update(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    const s = await service.updateSnapshot(u, Number(req.params.id), {
      movementFrom: toDate(req.body?.movementFrom), stockDate: toDate(req.body?.stockDate), note: req.body?.note,
    });
    if (!s) return res.status(404).json({ error: 'الجرد غير موجود' });
    res.json({ success: true, data: s });
  } catch (e) { res.status(500).json({ error: e.message }); }
}

export async function remove(req, res) {
  try {
    const u = await viewer(req, res); if (!u) return;
    const ok = await service.deleteSnapshot(u, Number(req.params.id));
    if (!ok) return res.status(404).json({ error: 'الجرد غير موجود' });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
