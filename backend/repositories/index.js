// Chooses the storage implementations used by the services.
// Capture metadata: PostgreSQL. Screenshot images: files in the uploads folder.
import path from 'node:path';
import config from '../config/env.js';
import { postgresCaptureRepository } from './postgresCaptureRepository.js';
import { postgresReportRepository } from './postgresReportRepository.js';
import { postgresJiraRepository } from './postgresJiraRepository.js';
import { postgresFlowpilotRepository } from './postgresFlowpilotRepository.js';
import { createFileScreenshotStore } from './fileScreenshotStore.js';

export const captureRepository = postgresCaptureRepository;
export const reportRepository = postgresReportRepository;
export const jiraRepository = postgresJiraRepository;
export const flowpilotRepository = postgresFlowpilotRepository;

export const screenshotStore = createFileScreenshotStore(
  path.join(config.storage.uploadsDir, 'screenshots')
);
