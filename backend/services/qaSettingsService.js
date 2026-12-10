// AI QA Agent → Agent Settings (read-only): the configuration the agent really uses, from backend/.env.
// Nothing can be changed from the browser, and no secret (API keys, passwords, tokens) is ever returned:
// only whether one is set.
import path from 'node:path';
import config from '../config/env.js';
import { isGeminiConfigured } from '../ai/geminiClient.js';
import { environmentProblem } from '../qa-agent/environment/qaEnvironment.js';
import { MAX_AUTOMATE } from './qaAutomationService.js';

/** GET /api/qa-agent/settings */
export function getSettings() {
  const qa = config.qaAgent;
  const env = qa.environment;
  const exec = qa.execution;
  return {
    editable: false,
    howToChange: 'Edit backend/.env and restart the backend. The variables are listed in backend/.env.example.',
    target: {
      repository: path.basename(qa.repoDir),
      variable: 'QA_AGENT_REPO_DIR',
      note: 'Git detection and the QA instance use this repository. Tests never run against your real BugSnap data.',
    },
    environment: {
      available: !environmentProblem(),
      problem: environmentProblem(),
      backendUrl: `http://localhost:${env.backendPort}`,
      frontendUrl: `http://localhost:${env.frontendPort}`,
      database: env.database,
      startTimeoutMs: env.startTimeoutMs,
      idleStopMs: env.idleStopMs,
      executionDisabled: qa.executionDisabled,
      credentials: 'None: the QA instance has no AI key, Jira or FlowPilot credentials.',
    },
    execution: {
      browser: 'Chromium (headless)',
      maxWorkers: exec.maxWorkers,
      testTimeoutMs: exec.testTimeoutMs,
      runTimeoutMs: exec.runTimeoutMs,
      maxCasesPerRun: exec.maxCasesPerRun,
      maxAutomatePerRequest: MAX_AUTOMATE,
      oneRunAtATime: true,
      traces: exec.traces,
      screenshots: 'On failure, password and data-sensitive fields masked',
      videos: 'Off',
    },
    ai: {
      configured: isGeminiConfigured(),
      provider: 'Google Gemini (the provider BugSnap already uses)',
      model: config.gemini.model || null,
      timeoutMs: config.gemini.timeoutMs,
      sendScreenshot: config.gemini.sendScreenshot,
      redaction: 'Text sent to the AI is redacted (emails, tokens, keys, card numbers and more).',
    },
    safety: [
      'People approve generated test cases before they are automated.',
      'Destructive and data-changing tests run only after approval for each run.',
      'AI never writes code: it returns step plans that BugSnap validates and compiles.',
      'Bugs are created only when a person asks; duplicates are linked, not repeated.',
      'The QA database is emptied before every run; your real data is never a target.',
    ],
    workDir: path.basename(qa.workDir),
  };
}
