// Central router: every feature router is mounted here under /api.
import { Router } from 'express';
import healthRoutes from './healthRoutes.js';
import captureRoutes from './captureRoutes.js';
import jiraRoutes from './jiraRoutes.js';
import flowpilotRoutes from './flowpilotRoutes.js';
import qaAgentRoutes from './qaAgentRoutes.js';
import analyticsRoutes from './analyticsRoutes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/captures', captureRoutes);
router.use('/jira', jiraRoutes);
router.use('/flowpilot', flowpilotRoutes);
router.use('/qa-agent', qaAgentRoutes);
router.use('/analytics', analyticsRoutes);

export default router;
