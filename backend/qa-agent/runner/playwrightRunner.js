// Runs compiled test files with Playwright and turns its JSON report into results.
//
// Every run gets its own folder: tests/<caseKey>.spec.ts (compiled by BugSnap from validated plans),
// a fixed playwright.config.mjs written here, report.json and artifacts/ (masked failure
// screenshots). Playwright runs as a separate, supervised program with a minimal environment (no API
// keys or credentials), limited workers, per-test and whole-run time limits, headless Chromium,
// no videos, and a trace only for failed tests when QA_AGENT_TRACES=on-failure (traces are not masked;
// the QA instance only holds test data). A fixed progress reporter writes progress.jsonl for live monitoring.
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../../config/env.js';
import { redactText } from '../../ai/redact.js';
import { minimalEnv, runToCompletion } from '../environment/processes.js';

const PLAYWRIGHT_CLI = path.join(config.qaAgent.repoDir, 'node_modules', '@playwright', 'test', 'cli.js');
const CASE_KEY = /^TC_[A-Z0-9]{1,20}_[0-9]{3,}$/;

function configSource({ baseUrl, workers, testTimeoutMs, traces = 'off' }) {
  const settings = {
    testDir: './tests',
    outputDir: './artifacts',
    timeout: testTimeoutMs,
    expect: { timeout: 5000 },
    workers,
    retries: 0,
    fullyParallel: true,
    forbidOnly: true,
    reporter: [['json', { outputFile: './report.json' }], ['line'], ['./progress-reporter.mjs']],
    use: {
      baseURL: baseUrl,
      headless: true,
      screenshot: 'off',
      trace: traces === 'on-failure' ? 'retain-on-failure' : 'off',
      video: 'off',
      actionTimeout: 10_000,
      navigationTimeout: 15_000,
    },
    projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  };
  return `// Written by BugSnap AI QA Agent for one run. Do not edit.\nexport default ${JSON.stringify(settings, null, 2)};\n`;
}

// Fixed source (never generated from AI output): appends one JSON line per event to progress.jsonl.
const PROGRESS_REPORTER = `// Written by BugSnap AI QA Agent for one run. Do not edit.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'progress.jsonl');
const write = (data) => fs.appendFileSync(file, JSON.stringify({ ...data, at: new Date().toISOString() }) + String.fromCharCode(10));

export default class ProgressReporter {
  onBegin(config, suite) { write({ event: 'begin', total: suite.allTests().length }); }
  onTestBegin(test) { write({ event: 'testBegin', file: path.basename(test.location.file) }); }
  onTestEnd(test, result) { write({ event: 'testEnd', file: path.basename(test.location.file), status: result.status, durationMs: Math.round(result.duration) }); }
  onEnd(result) { write({ event: 'end', status: result.status }); }
  printsToStdio() { return false; }
}
`;

/**
 * Live progress of a run from progress.jsonl: test case key → state. Unknown lines are ignored.
 * @returns {Promise<{ total: number|null, tests: Record<string, { state: string, durationMs?: number }> }>}
 */
export async function readProgress(runDir) {
  let content = '';
  try {
    content = await fs.readFile(path.join(runDir, 'progress.jsonl'), 'utf8');
  } catch {
    return { total: null, tests: {} };
  }
  const STATES = { passed: 'passed', failed: 'failed', timedOut: 'timed_out', skipped: 'skipped', interrupted: 'error' };
  let total = null;
  const tests = {};
  for (const line of content.split(String.fromCharCode(10))) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const caseKey = typeof event.file === 'string' ? event.file.replace(/[.]spec[.]ts$/, '') : '';
    if (event.event === 'begin' && Number.isInteger(event.total)) total = event.total;
    else if (event.event === 'testBegin' && CASE_KEY.test(caseKey)) tests[caseKey] = { state: 'running' };
    else if (event.event === 'testEnd' && CASE_KEY.test(caseKey)) {
      tests[caseKey] = { state: STATES[event.status] || 'error', durationMs: Number.isInteger(event.durationMs) ? event.durationMs : null };
    }
  }
  return { total, tests };
}

/**
 * Writes a run folder.
 * @param {string} runDir
 * @param {Array<{ caseKey: string, code: string }>} files
 */
export async function writeRunFolder(runDir, files, options) {
  const resolved = path.resolve(runDir);
  if (!resolved.startsWith(path.resolve(config.qaAgent.workDir) + path.sep)) throw new Error('Run folder outside the QA Agent work folder.');
  await fs.rm(resolved, { recursive: true, force: true });
  await fs.mkdir(path.join(resolved, 'tests'), { recursive: true });
  for (const file of files) {
    if (!CASE_KEY.test(file.caseKey)) throw new Error(`Invalid test case ID ${file.caseKey}`);
    await fs.writeFile(path.join(resolved, 'tests', `${file.caseKey}.spec.ts`), file.code, 'utf8');
  }
  await fs.writeFile(path.join(resolved, 'playwright.config.mjs'), configSource(options), 'utf8');
  await fs.writeFile(path.join(resolved, 'progress-reporter.mjs'), PROGRESS_REPORTER, 'utf8');
  return resolved;
}

/**
 * Runs Playwright in a prepared run folder.
 * @param {string} runDir
 * @param {{ apiBaseUrl: string, timeoutMs: number, list?: boolean, onStart?: (child) => void }} options
 */
export function runPlaywright(runDir, { apiBaseUrl = '', timeoutMs, list = false, onStart }) {
  return runToCompletion({
    script: PLAYWRIGHT_CLI,
    args: ['test', '--config', path.join(runDir, 'playwright.config.mjs'), ...(list ? ['--list', '--reporter', 'line'] : [])],
    cwd: runDir,
    env: minimalEnv({ QA_API_BASE_URL: apiBaseUrl, CI: '1', FORCE_COLOR: '0' }),
    timeoutMs,
    onStart,
  });
}

const STATUS = { passed: 'passed', failed: 'failed', timedOut: 'timed_out', skipped: 'skipped', interrupted: 'error' };
const clean = (message, max = 4000) => redactText(String(message || '').replace(/\x1b\[[0-9;]*m/g, '')).text.slice(0, max);

const NO_EVIDENCE = Object.freeze({ pageUrl: '', pageTitle: '', consoleErrors: [], failedRequests: [] });
const text = (value, max) => (typeof value === 'string' ? clean(value, max) : '');

/** The page evidence a failed test attached (see compilePlan), checked field by field and redacted. */
function readEvidence(attachments = []) {
  const attachment = attachments.find((a) => a.name === 'evidence' && typeof a.body === 'string');
  if (!attachment) return { ...NO_EVIDENCE };
  let data;
  try {
    data = JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8'));
  } catch {
    return { ...NO_EVIDENCE };
  }
  const list = (value) => (Array.isArray(value) ? value.slice(0, 50).filter((item) => item && typeof item === 'object') : []);
  const url = text(data.url, 2048);
  return {
    pageUrl: url.startsWith('http://') || url.startsWith('https://') ? url : '',
    pageTitle: text(data.title, 500),
    consoleErrors: list(data.consoleErrors).map((item) => ({
      type: item.type === 'pageerror' ? 'pageerror' : 'console',
      message: text(item.message, 2000),
    })),
    failedRequests: list(data.failedRequests).map((item) => ({
      method: text(item.method, 10),
      url: text(item.url, 500),
      status: Number.isInteger(item.status) ? item.status : 0,
      failure: text(item.failure, 300),
    })),
  };
}

function flattenSteps(steps = []) {
  return steps.map((step) => ({
    title: step.title,
    durationMs: Math.round(step.duration || 0),
    error: step.error ? clean(step.error.message, 1000) : '',
  }));
}

function collectSpecs(suite, out) {
  for (const spec of suite.specs || []) out.push({ file: path.basename(spec.file || suite.file || suite.title || ''), spec });
  for (const child of suite.suites || []) collectSpecs(child, out);
  return out;
}

/**
 * Reads report.json. Every requested case gets a result: test cases Playwright did not report
 * (for example because the run was stopped) are recorded as errors, never as passed.
 * @param {string} runDir
 * @param {Array<{ caseKey: string }>} cases
 * @param {string} fallbackError
 */
export async function readResults(runDir, cases, fallbackError) {
  let report = null;
  try {
    report = JSON.parse(await fs.readFile(path.join(runDir, 'report.json'), 'utf8'));
  } catch {
    /* no report: every case is an error */
  }
  const specs = report ? (report.suites || []).flatMap((suite) => collectSpecs(suite, [])) : [];
  const globalErrors = (report?.errors || []).map((error) => clean(error.message, 1000)).join('\n');

  return Promise.all(
    cases.map(async (testCase) => {
      const found = specs.find((entry) => entry.file === `${testCase.caseKey}.spec.ts`);
      const result = found?.spec.tests?.[0]?.results?.at(-1);
      if (!result) {
        return {
          caseKey: testCase.caseKey,
          status: 'error',
          durationMs: 0,
          errorMessage: clean(globalErrors || fallbackError || 'Playwright did not report a result for this test.'),
          failedStep: null,
          failedStepTitle: '',
          steps: [],
          artifacts: [],
          ...NO_EVIDENCE,
        };
      }
      const steps = flattenSteps(result.steps);
      const status = STATUS[result.status] || 'error';
      let failedIndex = steps.findIndex((step) => step.error);
      if (failedIndex === -1 && status !== 'passed' && status !== 'skipped') failedIndex = steps.length - 1;
      const failed = failedIndex >= 0 ? steps[failedIndex] : null;
      const number = failed ? Number(/^(\d+)\. /.exec(failed.title)?.[1]) || null : null;

      const artifacts = [];
      for (const attachment of result.attachments || []) {
        if (!['screenshot', 'trace'].includes(attachment.name) || !attachment.path) continue;
        const relative = path.relative(runDir, attachment.path);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        try {
          await fs.access(attachment.path);
          artifacts.push({
            name: attachment.name,
            contentType: attachment.name === 'trace' ? 'application/zip' : 'image/png',
            path: relative.split(path.sep).join('/'),
          });
        } catch {
          /* missing file: not listed */
        }
      }
      const errorMessage = (result.errors || []).map((error) => error.message).join('\n') || result.error?.message || '';
      return {
        caseKey: testCase.caseKey,
        status,
        durationMs: Math.round(result.duration || 0),
        errorMessage: status === 'passed' ? '' : clean(errorMessage || (status === 'timed_out' ? 'The test exceeded its time limit.' : '')),
        failedStep: status === 'passed' ? null : number,
        failedStepTitle: status === 'passed' || !failed ? '' : failed.title.replace(/^\d+\. /, ''),
        steps,
        artifacts,
        ...readEvidence(result.attachments),
      };
    })
  );
}
