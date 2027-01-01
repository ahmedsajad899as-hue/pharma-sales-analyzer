import { Router } from 'express';
import { listCompanyMembers, getMemberAreas, setMemberAreas, getRepAreas, setRepAreas, updateMember, setMemberTeamLeader, listMembersUsage } from './company-members.controller.js';
import { newUserOptions, newUserCompanyItems, createMemberUser, getMemberWork, setMemberWork } from './company-members.create.js';
import { getMemberScope, setMemberScope, previewBroadcast, runBroadcast, setAutoBroadcast } from './company-members.scope.js';
import { getMemberAreaCoverage, newUserAreaCoverage } from './area-coverage.js';
import { requireAuth } from '../../middleware/authMiddleware.js';

const router = Router();

// Only company_manager (and admins/managers as fallback) can access these
function requireCompanyManagerOrAdmin(req, res, next) {
  const allowed = new Set(['company_manager', 'office_hr', 'office_manager', 'office_employee', 'admin', 'manager']);
  if (!allowed.has(req.user?.role)) {
    return res.status(403).json({ error: 'هذه العملية تتطلب صلاحيات مدير الشركة.' });
  }
  next();
}

// التيم ليدر: عرض مندوبيه فقط (النطاق في teamLeaderMemberIds) — كل ما بعده من تعديل مغلق عليه
const onlyTeamLeader = (req, res, next) => (req.user?.role === 'team_leader' ? next() : next('route'));
router.get('/', requireAuth, onlyTeamLeader, listCompanyMembers);

// حالة الدخول والموقع: التيم ليدر ومدير الشركة، كلٌّ لمن تحته
router.get('/usage', requireAuth, listMembersUsage);

router.use(requireAuth, requireCompanyManagerOrAdmin);

router.get('/',                     listCompanyMembers);
// Specific routes BEFORE parameterized routes to avoid conflicts
// إضافة مستخدم من إدارة المكتب (company-members.create.js — يتحقق من الدور والميزة بنفسه)
router.get('/new-user/options',       newUserOptions);
router.get('/new-user/company-items', newUserCompanyItems);
router.get('/new-user/area-coverage', newUserAreaCoverage);
router.post('/new-user',              createMemberUser);
router.get('/by-rep/:repId/areas',  getRepAreas);
router.put('/by-rep/:repId/areas',  setRepAreas);
router.get('/:userId/areas',        getMemberAreas);
router.put('/:userId/areas',        setMemberAreas);
router.get('/:userId/area-coverage', getMemberAreaCoverage); // من يغطي كل منطقة من التيم
// مدير مسوقي المحافظات: شركات وايتمات وهاتف مسوّقه
router.get('/:userId/work',         getMemberWork);
router.put('/:userId/work',         setMemberWork);
// شركات وايتمات العضو (أو مدير الشركة لنفسه) من شركات المكتب + تعميمها على التيم
router.get('/:userId/scope',        getMemberScope);
router.put('/:userId/scope',        setMemberScope);
router.get('/:userId/broadcast',    previewBroadcast);
router.post('/:userId/broadcast',   runBroadcast);
router.put('/:userId/auto-broadcast', setAutoBroadcast); // تعميم تلقائي مع كل تعديل
router.put('/:userId/team-leader',  setMemberTeamLeader);
router.patch('/:userId',            updateMember);

export default router;
