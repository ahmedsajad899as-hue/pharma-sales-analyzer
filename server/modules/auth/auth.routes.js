import { Router } from 'express';
import { login, me, changePassword, logout } from './auth.controller.js';
import { quickSearch, quickLogin, setQuickPin, quickEnabled, quickHandoff, quickResume } from './quickLogin.js';
import { requireAuth } from '../../middleware/authMiddleware.js';

const router = Router();

router.post('/login',           login);
router.post('/logout',          requireAuth, logout);
// الدخول السريع للمندوب باختيار اسمه — راجع quickLogin.js
router.get('/quick/enabled',  quickEnabled);
router.get('/quick/search',   quickSearch);
router.post('/quick/login',   quickLogin);
router.post('/quick/resume',  requireAuth, quickResume);
router.post('/quick/handoff', requireAuth, quickHandoff);
router.post('/quick/pin',     requireAuth, setQuickPin);
router.get('/me',               requireAuth, me);
router.post('/change-password', requireAuth, changePassword);

export default router;
