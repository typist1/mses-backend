import express from 'express';
import authMiddleware from '../middleware/authMiddleware.js';
import analysisController from '../controllers/analysisController.js';

const router = express.Router();

router.post('/', authMiddleware, analysisController.runAnalysis);
router.get('/', authMiddleware, analysisController.listAnalyses);
router.get('/:id', authMiddleware, analysisController.getAnalysis);
router.patch('/:id', authMiddleware, analysisController.updateAnalysis);

export default router;
