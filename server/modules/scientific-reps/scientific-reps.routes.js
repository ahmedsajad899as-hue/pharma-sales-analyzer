import { Router } from 'express';
import * as ctrl from './scientific-reps.controller.js';

const router = Router();

// CRUD
router.post('/',          ctrl.createRep);
router.get('/',           ctrl.listReps);
router.get('/my-areas',            ctrl.getMyAreas);            // must be before /:id
router.get('/my-marketers-scope',  ctrl.getMyMarketersScope);   // must be before /:id
router.get('/my-commercial-reps',  ctrl.getMyCommercialReps);    // must be before /:id
router.get('/my-shared-items',     ctrl.getMySharedItems);       // must be before /:id
router.post('/sync-commercials-by-file', ctrl.syncCommercialsByFile); // must be before /:id

// Globally-blocked commercial reps / areas / items (hidden from sci-rep reports
// only) — before /:id
// Master on/off switch for the whole block feature (kept lists apply only when on)
router.get('/blocking-enabled',           ctrl.getBlockingEnabled);
router.patch('/blocking-enabled',         ctrl.setBlockingEnabled);

// Master on/off switch: exclude warehouse (مذخر) sales/returns from sci-rep reports
router.get('/exclude-warehouse-sales',    ctrl.getExcludeWarehouseSales);
router.patch('/exclude-warehouse-sales',  ctrl.setExcludeWarehouseSales);

// «المندوب العام»: إظهار مبيعه لمدراء الشركات في التحليل الشامل
router.get('/show-general-rep',           ctrl.getShowGeneralRep);
router.patch('/show-general-rep',         ctrl.setShowGeneralRep);

router.get('/blocked-commercials',        ctrl.listBlockedCommercials);
router.post('/blocked-commercials',       ctrl.addBlockedCommercial);
router.patch('/blocked-commercials/:blockId',  ctrl.setBlockedCommercialEnabled); // {enabled} — تعليق/استئناف بلا حذف
router.delete('/blocked-commercials/:blockId', ctrl.removeBlockedCommercial);

// مطابقة أسماء المندوبين في ملفات ميركاتو مع سجلات المندوبين العلميين — قبل /:id
router.get('/rep-names/check',          ctrl.checkRepNames);   // ?fileIds=1,2
router.post('/rep-names',               ctrl.saveRepNames);    // { links:[{fromName, scientificRepId|null}] }
router.delete('/rep-names/:fromKey',    ctrl.deleteRepNameLink);
router.get('/user-period/:userId', ctrl.getUserPeriod); // نموذج تعديل الحساب
router.get('/periods',                ctrl.getRepPeriods);   // بداية الاحتساب + أسماء أصحاب الحساب السابقين
router.get('/external-names',           ctrl.searchExternalNames); // ?source=dofied|mercato&q= — إكمال اسم المندوب من الملفات
router.get('/external-identity',        ctrl.getExternalIdentity); // ?repId=|userId= — تنبيه «اربط المندوب»
router.post('/external-identity',       ctrl.setExternalIdentity); // موظف المكتب: رقم/اسم دوفايد، اسم ميركاتو
router.get('/external-links',           ctrl.getExternalLinks); // ?repIds=&userIds= — مربوط بدوفايد/ميركاتو؟

// حجب جزئي: مناطق محددة لمندوب تجاري محدد — قبل /:id
router.get('/blocked-rep-areas',        ctrl.listBlockedRepAreas);
router.post('/blocked-rep-areas',       ctrl.addBlockedRepArea);       // { repName, areaName }
router.patch('/blocked-rep-areas/:blockId',  ctrl.setBlockedRepAreaEnabled); // {enabled}
router.delete('/blocked-rep-areas/:blockId', ctrl.removeBlockedRepArea);

// حجب جزئي: آيتم محدد مرتبط باسم معيّن داخل «معلومات الزبون» — قبل /:id
router.get('/blocked-customer-info-items',        ctrl.listBlockedCustomerInfoItems);
router.post('/blocked-customer-info-items',       ctrl.addBlockedCustomerInfoItem);       // { customerInfoName, itemName }
router.patch('/blocked-customer-info-items/:blockId',  ctrl.setBlockedCustomerInfoItemEnabled); // {enabled}
router.delete('/blocked-customer-info-items/:blockId', ctrl.removeBlockedCustomerInfoItem);

// ملخص صافي المبيع + طلبيات المكتب/المذخر لكل المندوبين العلميين دفعة واحدة — قبل /:id
router.get('/warehouse-summary', ctrl.getWarehouseSummaryAll); // ?repIds=1,2,3
router.get('/marketer-file-coverage', ctrl.getMarketerFileCoverage); // أسماء ملف المسوقين بلا مسوّق — قبل /:id
router.get('/province-map', ctrl.getProvinceMap); // ?repIds=1,2,3 — must be before /:id

router.get('/customer-info-values', ctrl.listCustomerInfoValues); // ?fileIds=1,2 — before /:id
router.get('/group-report',         ctrl.getGroupReport);         // ?repIds=1,2&label= — before /:id
router.get('/marketer-all-lines',   ctrl.getMarketerAllLines);   // ?repIds=&fileIds=&month=&day= — لكوديشن كل المحافظات (المسوقون) — before /:id
router.get('/marketers-warehouse',  ctrl.getMarketersWarehouse);  // ?company= — before /:id
router.patch('/:id/pharmacy',       ctrl.setPharmacySettings);    // { repKind, customerInfoLabels }
router.get('/:id/effective-items',  ctrl.getEffectiveItems);
router.get('/:id/marketer-lines',   ctrl.getMarketerLines);  // ?province=&fileIds=&month= — سطور مبيع المسوّق
router.get('/:id/file-names',       ctrl.getMarketerFileNames);  // ?fileIds=&month= — أسماء ملف المسوقين للربط
router.post('/:id/file-names',      ctrl.saveMarketerFileNames); // { names:[fromName], remove:[fromKey] }
router.get('/blocked/:kind',        ctrl.listBlockedEntities);   // kind: area | item | pharmacy
router.post('/blocked/:kind',       ctrl.addBlockedEntity);
router.patch('/blocked/:kind/:blockId',  ctrl.setBlockedEntityEnabled); // {enabled} — تعليق/استئناف بلا حذف
router.delete('/blocked/:kind/:blockId', ctrl.removeBlockedEntity);

router.get('/:id',        ctrl.getRep);
router.patch('/:id', ctrl.updateRep);
router.delete('/:id', ctrl.deleteRep);

// Assignments
router.put('/:id/areas',           ctrl.assignAreas);
router.put('/:id/items',           ctrl.assignItems);
router.put('/:id/companies',       ctrl.assignCompanies);
router.put('/:id/commercial-reps', ctrl.assignCommercialReps);

// Report
router.get('/:id/report', ctrl.getRepReport);

export default router;
