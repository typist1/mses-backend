import express from 'express';
import authController from '../controllers/authController.js';

const router = express.Router();

router.post('/signup', authController.signup);
router.get('/me', authController.getMe);
router.get('/profile', authController.getMe);
router.post('/token', authController.handleToken);

export default router;
