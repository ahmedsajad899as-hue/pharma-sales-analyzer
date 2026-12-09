import express from 'express';
import multer from 'multer';
import {
  listAllUsers, getUser, getUserPassword, createUser, updateUser,
  setUserCompanies, setUserAreas, setUserProvinces, setUserSubProvinces, setUserItems, setUserLines,
  setUserManagers, setUserSubordinates, setUserInteractions, setUserFeatures, bulkSetUserFeature, setUserAllAreas,
  syncManagerScopeToSubordinates, syncProvinceLeaderScope,
  setUserStockCompanies, setUserStockItems,
  getUserRepInfo, getUserCompanyItems, getUserItemTiers, setUserItemTiers,
  deleteUser, listProvinceStructure, setProvinceLeader, setMarketersOfficeSource,
} from './admin-users.controller.js';
import { previewUsersImport, commitUsersImport } from './admin-users-import.js';
import { createProvinceSeats, createProvinceMarketers, saveProvinceRepSeats, saveProvinceSeatSplit, provinceSeatOptions } from './province-seats.js';
import { saQuickLogin, saQuickLoginSetting, saGetQuickPin } from '../auth/quickLogin.js';
import { requireSuperAdmin } from '../../middleware/superAdminMiddleware.js';
import { userSalesStart } from '../../lib/repPeriods.js';

const router = express.Router();
const upload = multer({ dest: 'uploads/' });

router.use(requireSuperAdmin);

router.get('/',            listAllUsers);
router.get('/quick-login-setting', saQuickLoginSetting); // المفتاح العام للدخول السريع — قبل '/:id'
router.put('/quick-login-setting', saQuickLoginSetting);
router.get('/province-structure', listProvinceStructure); // قبل '/:id'
router.put('/province-structure/leader', setProvinceLeader);
router.post('/province-structure/seats', createProvinceSeats);
router.get('/province-structure/seat-options', provinceSeatOptions);
router.post('/province-structure/rep-seats', saveProvinceRepSeats);
router.put('/province-structure/seat-split', saveProvinceSeatSplit);
router.post('/province-structure/marketers', createProvinceMarketers);
router.get('/:id/rep-info',      getUserRepInfo);
router.get('/:id/company-items', getUserCompanyItems);
router.get('/:id/item-tiers',    getUserItemTiers);
router.get('/:id/password',      getUserPassword);
router.post('/import/preview', upload.single('file'), previewUsersImport);
router.post('/import/commit',  commitUsersImport);
// قبل '/:id' كي لا يُفسَّر "bulk-features" كمعرّف مستخدم
router.put('/bulk-features', bulkSetUserFeature);
router.put('/marketers/office-source', setMarketersOfficeSource); // «مبيع المكتب» للمسوقين — سوبر أدمن فقط
router.get('/:id/sales-start', async (req, res, next) => {
  try { res.json({ success: true, data: await userSalesStart(Number(req.params.id)) }); } catch (err) { next(err); }
}); // بداية احتساب المبيعات — lib/repPeriods.js
router.get('/:id/quick-pin',   saGetQuickPin); // عرض رمز الدخول السريع
router.put('/:id/quick-login', saQuickLogin); // فك حجز الدخول السريع / مسح الرمز / تعطيله
router.get('/:id',         getUser);
router.post('/',           createUser);
router.put('/:id',         updateUser);
router.delete('/:id',      deleteUser);

// Assignment endpoints
router.put('/:id/companies',    setUserCompanies);
router.put('/:id/areas',        setUserAreas);
router.put('/:id/provinces',    setUserProvinces);
router.put('/:id/sub-provinces', setUserSubProvinces);
// راية «كل المناطق والمحافظات تلقائياً» — تُغني عن التعيين اليدوي لحسابات الإدارة
router.put('/:id/all-areas',    setUserAllAreas);
router.put('/:id/items',        setUserItems);
// فئات ايتمات المسوّق (رئيسي/ثانوي) + وضع حساب الثانوية — lib/itemTiers.js
router.put('/:id/item-tiers',   setUserItemTiers);
// نطاق ستوك مستقل — راجع server/lib/stockScope.js
router.put('/:id/stock-companies', setUserStockCompanies);
router.put('/:id/stock-items',     setUserStockItems);
router.put('/:id/lines',        setUserLines);
router.put('/:id/managers',     setUserManagers);
router.put('/:id/subordinates', setUserSubordinates);
// مزامنة شركات/ايتمات هذا الحساب (مدير) على كل من تحته في التسلسل الإداري
router.post('/:id/sync-to-subordinates', syncManagerScopeToSubordinates);
router.post('/:id/sync-to-province-leaders', syncProvinceLeaderScope);
router.put('/:id/interactions', setUserInteractions);
router.put('/:id/features',     setUserFeatures);

export default router;
