// Chooses the storage implementations used by the services.
// Capture metadata: PostgreSQL. Screenshot images: files in the uploads folder.
import path from 'node:path';
import config from '../config/env.js';
import { postgresCaptureRepository } from './postgresCaptureRepository.js';
import { postgresReportRepository } from './postgresReportRepository.js';
import { postgresJiraRepository } from './postgresJiraRepository.js';
import { postgresFlowpilotRepository } from './postgresFlowpilotRepository.js';
import { postgresQaFeatureRepository } from './postgresQaFeatureRepository.js';
import { postgresQaTestCaseRepository } from './postgresQaTestCaseRepository.js';
import { postgresQaAutomationRepository } from './postgresQaAutomationRepository.js';
import { postgresQaAgentJobRepository } from './postgresQaAgentJobRepository.js';
import { postgresQaCommitTriggerRepository } from './postgresQaCommitTriggerRepository.js';
import { postgresQaCiRepository } from './postgresQaCiRepository.js';
import { createFileScreenshotStore } from './fileScreenshotStore.js';
import { postgresRecordingRepository } from './postgresRecordingRepository.js';
import { postgresReproductionRepository } from './postgresReproductionRepository.js';
import { postgresQualityAnalyticsRepository } from './postgresQualityAnalyticsRepository.js';
import { createFileRecordingStore } from './fileRecordingStore.js';

export const captureRepository = postgresCaptureRepository;
export const reportRepository = postgresReportRepository;
export const jiraRepository = postgresJiraRepository;
export const flowpilotRepository = postgresFlowpilotRepository;
export const qaFeatureRepository = postgresQaFeatureRepository;
export const qaTestCaseRepository = postgresQaTestCaseRepository;
export const qaAutomationRepository = postgresQaAutomationRepository;
export const qaAgentJobRepository = postgresQaAgentJobRepository;
export const qaCommitTriggerRepository = postgresQaCommitTriggerRepository;
export const qaCiRepository = postgresQaCiRepository;

export const screenshotStore = createFileScreenshotStore(
  path.join(config.storage.uploadsDir, 'screenshots')
);

// Instant Replay screen recordings: metadata in PostgreSQL, videos as files.
export const recordingRepository = postgresRecordingRepository;
export const recordingStore = createFileRecordingStore(path.join(config.storage.uploadsDir, 'recordings'));

// Quality Analytics: bug reproduction attempts and the dashboard's aggregate queries.
export const reproductionRepository = postgresReproductionRepository;
export const qualityAnalyticsRepository = postgresQualityAnalyticsRepository;
