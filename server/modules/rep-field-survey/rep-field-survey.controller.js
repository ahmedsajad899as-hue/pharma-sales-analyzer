import * as svc from './rep-field-survey.service.js';

// الاسم المكرر لا يُحفظ تلقائياً: يُرجَع 409 مع السجلات المطابقة ليقرر المستخدم
function duplicateResponse(res, data) {
  return res.status(409).json({
    success: false,
    code: 'DUPLICATE_NAME',
    message: 'الاسم موجود بالفعل. اختر: دمج الصيدليات مع الموجود، أو حفظه كسجل جديد.',
    matches: data.matches,
  });
}

// GET /api/rep-field-survey/entries?repUserId=&kind=doctor|pharmacy
export async function listEntries(req, res, next) {
  try {
    const repUserId = req.query.repUserId ? Number(req.query.repUserId) : null;
    const kind      = req.query.kind === 'doctor' || req.query.kind === 'pharmacy' ? req.query.kind : null;
    const data = await svc.listEntries(req.user, { repUserId, kind });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/doctors
export async function createDoctor(req, res, next) {
  try {
    const data = await svc.createDoctorEntry(req.user, req.body);
    if (data.duplicate) return duplicateResponse(res, data);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/pharmacies
export async function createPharmacy(req, res, next) {
  try {
    const data = await svc.createPharmacyEntry(req.user, req.body);
    if (data.duplicate) return duplicateResponse(res, data);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
}

// PATCH /api/rep-field-survey/entries/:id — تعديل سجل يملكه المندوب
export async function updateEntry(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'معرّف غير صالح' });
    const data = await svc.updateEntry(req.user, id, req.body);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// DELETE /api/rep-field-survey/entries/:id — مدير الشركة فقط
export async function deleteEntry(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'معرّف غير صالح' });
    const data = await svc.deleteEntry(req.user, id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/entries/:id/confirm — «نعم، هذا هو» بدل سجل جديد
export async function confirmEntry(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'معرّف غير صالح' });
    const data = await svc.confirmEntry(req.user, id, req.body ?? {});
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// GET /api/rep-field-survey/compare?repUserId= — مقارنة سيرفي مندوب بالسيرفي السابق لمناطقه
export async function compare(req, res, next) {
  try {
    const repUserId = Number(req.query.repUserId);
    if (!Number.isInteger(repUserId) || repUserId <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'اختر مندوباً' });
    const data = await svc.compareRepSurvey(req.user, repUserId);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/compare/merge { keepId, dropId, useName, useLocation }
export async function mergeEntries(req, res, next) {
  try {
    res.json({ success: true, data: await svc.mergeEntries(req.user, { ...req.body, renameNear: undefined }) });
  } catch (err) { next(err); }
}

export async function compareMerge(req, res, next) {
  try {
    const data = await svc.mergeComparedEntries(req.user, req.body ?? {});
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

const CONF_STATUSES = new Set(['pending', 'approved', 'reverted', 'none', 'changes']);

// GET /api/rep-field-survey/confirmations?status=&repUserId= — سجل التأكيدات والتعديلات
export async function listConfirmations(req, res, next) {
  try {
    const status = CONF_STATUSES.has(req.query.status) ? req.query.status : null;
    const repUserId = req.query.repUserId ? Number(req.query.repUserId) : null;
    res.json({ success: true, data: await svc.listConfirmations(req.user, { status, repUserId }) });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/confirmations/:id/review { action: approve|revert, note? }
export async function reviewConfirmation(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'معرّف غير صالح' });
    res.json({ success: true, data: await svc.reviewConfirmation(req.user, id, req.body ?? {}) });
  } catch (err) { next(err); }
}

// GET /api/rep-field-survey/areas/catalog
export async function areaCatalog(req, res, next) {
  try {
    res.json({ success: true, data: await svc.listAreaCatalog(req.user) });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/areas/link { name, sameAsId | parentId | provinceId, subProvinceId? }
export async function linkArea(req, res, next) {
  try {
    res.json({ success: true, data: await svc.linkSurveyArea(req.user, req.body) });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/areas/rename  { from, to }
export async function renameArea(req, res, next) {
  try {
    const data = await svc.renameSurveyArea(req.user, req.body);
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/areas/sub-areas  { parent, add?: string[], remove?: string[] }
export async function setSubAreas(req, res, next) {
  try {
    res.json({ success: true, data: await svc.setSurveySubAreas(req.user, req.body) });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/specialties/auto-merge  { apply?: boolean }
export async function autoMergeSpecialties(req, res, next) {
  try {
    const data = await svc.autoMergeSpecialties(req.user, { apply: req.body?.apply === true });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/entries/:id/close — «مغلق/غير موجود» (reason فارغ = إعادة فتح)
export async function closeEntry(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'معرّف غير صالح' });
    res.json({ success: true, data: await svc.closeEntry(req.user, id, req.body ?? {}) });
  } catch (err) { next(err); }
}

// POST /api/rep-field-survey/photo — صورة الواجهة (مضغوطة في المتصفح) → رابطها
export async function uploadPhoto(req, res) {
  if (!req.file) return res.status(400).json({ success: false, code: 'VALIDATION_ERROR', message: 'لم تصل صورة' });
  res.status(201).json({ success: true, data: { url: `/uploads/rep-survey/${req.file.filename}` } });
}
