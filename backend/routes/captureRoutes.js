import { Router } from 'express';
import {
  listCaptures,
  createCapture,
  getCapture,
  updateCapture,
  deleteCapture,
  getCaptureScreenshot,
} from '../controllers/captureController.js';
import { analyzeCapture, getLatestReport } from '../controllers/analysisController.js';
import { saveReview, approveReport, reopenReport, exportJson, exportPdf } from '../controllers/reportController.js';
import { getCaptureJira, submitIssue } from '../controllers/jiraController.js';
import { getCaptureFlowPilot, submitBug } from '../controllers/flowpilotController.js';

const router = Router();

// Express 5 forwards errors from async handlers to the error handler automatically.
router.get('/', listCaptures);
router.post('/', createCapture);
router.get('/:id', getCapture);
router.put('/:id', updateCapture);
router.delete('/:id', deleteCapture);
router.get('/:id/screenshot', getCaptureScreenshot);
router.post('/:id/analyze', analyzeCapture);
router.get('/:id/report', getLatestReport);
router.put('/:id/report', saveReview);
router.post('/:id/report/approve', approveReport);
router.post('/:id/report/reopen', reopenReport);
router.get('/:id/report/export.json', exportJson);
router.get('/:id/report/export.pdf', exportPdf);
router.get('/:id/jira', getCaptureJira);
router.post('/:id/jira', submitIssue);
router.get('/:id/flowpilot', getCaptureFlowPilot);
router.post('/:id/flowpilot', submitBug);

export default router;
