import express, { Router } from 'express';
import config from '../config/env.js';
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
import { listReproductions, createReproduction, updateReproduction, deleteReproduction } from '../controllers/reproductionController.js';
import { uploadRecording, getRecording, streamRecording, deleteRecording } from '../controllers/recordingController.js';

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

// Bug reproduction attempts (Quality Analytics).
router.get('/:id/reproductions', listReproductions);
router.post('/:id/reproductions', createReproduction);
router.put('/:id/reproductions/:attemptId', updateReproduction);
router.delete('/:id/reproductions/:attemptId', deleteReproduction);

// Instant Replay screen recording (raw WebM body; only this route accepts video).
router.post('/:id/recording', express.raw({ type: 'video/webm', limit: config.maxRecordingBytes }), uploadRecording);
router.get('/:id/recording', getRecording);
router.get('/:id/recording/video', streamRecording);
router.delete('/:id/recording', deleteRecording);

export default router;
