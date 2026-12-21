import express from 'express';
import multer from 'multer';
import authMiddleware from '../middleware/authMiddleware.js';
import resumeController from '../controllers/resumeController.js';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only PDF and DOCX files are allowed.'));
    }
  },
});

router.get('/', authMiddleware, resumeController.listResumes);
router.post('/upload', authMiddleware, upload.single('file'), resumeController.uploadResume);
router.put('/reorder', authMiddleware, resumeController.reorderResumes);
router.delete('/:id', authMiddleware, resumeController.deleteResume);
router.get('/:id/download', authMiddleware, resumeController.downloadResume);
router.put('/:id/active', authMiddleware, resumeController.setActiveResume);
router.patch('/:id', authMiddleware, resumeController.updateResume);
router.put('/:id/file', authMiddleware, upload.single('file'), resumeController.replaceResumeFile);
router.post('/:id/parse', authMiddleware, resumeController.parseResume);

export default router;
