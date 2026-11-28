import { Router } from 'express';
import {
  getStatus,
  connect,
  callback,
  disconnect,
  listProjects,
  listIssueTypes,
  getFieldMetadata,
} from '../controllers/jiraController.js';

const router = Router();

router.get('/status', getStatus);
router.get('/oauth/connect', connect);
router.get('/oauth/callback', callback);
router.post('/disconnect', disconnect);
router.get('/projects', listProjects);
router.get('/projects/:projectKey/issue-types', listIssueTypes);
router.get('/projects/:projectKey/issue-types/:issueTypeId/fields', getFieldMetadata);

export default router;
