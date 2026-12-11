// Quality Analytics: aggregate bug statistics (never individual bug details) and their exports.
import { Router } from 'express';
import { getQualityAnalytics, exportQualityCsv, exportQualityPdf, getModules } from '../controllers/analyticsController.js';

const router = Router();

router.get('/quality', getQualityAnalytics);
router.get('/quality/export.csv', exportQualityCsv);
router.get('/quality/export.pdf', exportQualityPdf);
router.get('/modules', getModules);

export default router;
