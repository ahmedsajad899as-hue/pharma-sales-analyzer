import express from 'express';
import multer from 'multer';
import {
  listCompanies, getCompany, createCompany, updateCompany, deleteCompany,
  listLines, createLine, updateLine, deleteLine,
  setLineItems, getAllLines,
  createCompanyItem, updateCompanyItem, deleteCompanyItem, transferCompanyItem,
  importCompanyItems, importCompanyItemsJson,
  getCompanyOrg,
  listCompanyAliases, createCompanyAlias, deleteCompanyAlias,
  getReviewQueue, resolveReviewItem, listAllCatalogItems,
  getItemMergeSuggestions, mergeCatalogItems,
} from './companies.controller.js';
import { listCompanyNameAliases, createCompanyNameAlias, deleteCompanyNameAlias } from './company-name-alias.controller.js';
import { requireSuperAdmin } from '../../middleware/superAdminMiddleware.js';
import { setPharmacyExclusion, getYazenMatchStatus, rerunYazenMatch } from './pharmacy-exclusion.controller.js';

const router = express.Router();
const memUpload = multer({ storage: multer.memoryStorage() });

router.use(requireSuperAdmin);

// Static routes first (must be before /:id)
router.get('/all-lines',  getAllLines);
router.get('/all-items',  listAllCatalogItems);
router.get('/yazen-match/status', getYazenMatchStatus);
router.post('/yazen-match/rerun', rerunYazenMatch);

// Companies
router.get('/',           listCompanies);
router.get('/:id/org',    getCompanyOrg);
router.get('/:id',        getCompany);
router.post('/',          createCompany);
router.put('/:id',        updateCompany);
router.delete('/:id',     deleteCompany);
// «بدون الفارمسي»: معلومات الزبون أو مطابقة اليزن
router.put('/:id/pharmacy-exclusion', setPharmacyExclusion);

// Items within a company
router.post('/:id/items',                  createCompanyItem);
router.patch('/:id/items/:itemId',         updateCompanyItem);
router.post('/:id/items/bulk',             importCompanyItemsJson);
router.post('/:id/items/import',           memUpload.single('file'), importCompanyItems);
router.delete('/:id/items/:itemId',        deleteCompanyItem);
router.post('/:id/items/:itemId/transfer', transferCompanyItem);
router.get ('/:id/item-merge-suggestions', getItemMergeSuggestions);
router.post('/:id/items/merge',            mergeCatalogItems);

// Aliases (قواعد التوحيد) within a company
router.get('/:id/aliases',                 listCompanyAliases);
router.post('/:id/aliases',                createCompanyAlias);
router.delete('/:id/aliases/:aliasId',     deleteCompanyAlias);

// Company-name aliases (اسم الشركة كما يرد بالملفات → هذي الشركة تحديداً)
router.get   ('/:id/company-aliases',          listCompanyNameAliases);
router.post  ('/:id/company-aliases',          createCompanyNameAlias);
router.delete('/:id/company-aliases/:aliasId', deleteCompanyNameAlias);

// Review queue (الايتمات المؤقتة غير المطابقة)
router.get('/:id/review-queue',            getReviewQueue);
router.post('/:id/review-queue/resolve',   resolveReviewItem);

// Lines within a company
router.get('/:id/lines',               listLines);
router.post('/:id/lines',              createLine);
router.put('/:id/lines/:lineId',       updateLine);
router.delete('/:id/lines/:lineId',    deleteLine);
router.put('/:id/lines/:lineId/items', setLineItems);

export default router;
