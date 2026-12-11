// AI QA Agent backend calls (/api/qa-agent/*). Errors are ApiErrors, like every other call.
import { API_BASE_URL, ApiError, request } from './api.js';

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function fetchQaOverview(signal) {
  return request('/api/qa-agent/overview', { signal });
}

export function fetchQaRepository(signal) {
  return request('/api/qa-agent/repository', { signal });
}

/** Preview of what a commit / branch comparison / set of files affects. Nothing is saved. */
export function detectFeatureChanges(detection, signal) {
  return request('/api/qa-agent/features/detect', { ...json('POST', detection), signal });
}

export async function fetchQaFeatures(signal) {
  const body = await request('/api/qa-agent/features', { signal });
  return body.features;
}

export function fetchQaFeature(id, signal) {
  return request(`/api/qa-agent/features/${encodeURIComponent(id)}`, { signal });
}

export function createQaFeature(feature) {
  return request('/api/qa-agent/features', json('POST', feature));
}

export function updateQaFeature(id, changes) {
  return request(`/api/qa-agent/features/${encodeURIComponent(id)}`, json('PUT', changes));
}

export function redetectQaFeature(id) {
  return request(`/api/qa-agent/features/${encodeURIComponent(id)}/redetect`, { method: 'POST' });
}

export function deleteQaFeature(id) {
  return request(`/api/qa-agent/features/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---- Phase 2: requirement analysis and test cases ----

/** Asks the AI to analyse the feature and design test cases. Returns { run, testCases, duplicates }. */
export function generateQaTestCases(featureId, instructions = '') {
  return request(`/api/qa-agent/features/${encodeURIComponent(featureId)}/generate`, json('POST', { instructions }));
}

/** { latest: run with analysis + scenarios | null, runs: summaries } */
export function fetchQaFeatureAnalysis(featureId, signal) {
  return request(`/api/qa-agent/features/${encodeURIComponent(featureId)}/analysis`, { signal });
}

const filterQuery = (filters = {}) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, String(value));
  const query = params.toString();
  return query ? `?${query}` : '';
};

export async function fetchQaTestCases(filters, signal) {
  const body = await request(`/api/qa-agent/test-cases${filterQuery(filters)}`, { signal });
  return body.testCases;
}

export function fetchQaTestCase(id, signal) {
  return request(`/api/qa-agent/test-cases/${encodeURIComponent(id)}`, { signal });
}

/** changes must include the version that was edited. */
export function updateQaTestCase(id, changes) {
  return request(`/api/qa-agent/test-cases/${encodeURIComponent(id)}`, json('PUT', changes));
}

export function approveQaTestCases(ids) {
  return request('/api/qa-agent/test-cases/approve', json('POST', { ids }));
}

export function reopenQaTestCase(id) {
  return request(`/api/qa-agent/test-cases/${encodeURIComponent(id)}/reopen`, { method: 'POST' });
}

export function regenerateQaTestCases(ids, instructions = '') {
  return request('/api/qa-agent/test-cases/regenerate', json('POST', { ids, instructions }));
}

/** Deletes drafts only; approved cases are kept and listed in keptApproved. */
export function deleteQaDraftTestCases(ids) {
  return request('/api/qa-agent/test-cases/delete', json('POST', { ids }));
}

export function deleteQaTestCase(id) {
  return request(`/api/qa-agent/test-cases/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/**
 * Downloads the test cases matching the filters as CSV or Excel.
 * @param {'csv' | 'xlsx'} format
 */
export async function downloadQaTestCases(format, filters) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/qa-agent/test-cases/export.${format}${filterQuery(filters)}`);
  } catch {
    throw new ApiError(`Cannot reach the backend at ${API_BASE_URL}. Is it running?`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error?.message || `Export failed with status ${response.status}`, response.status, { code: body?.error?.code });
  }
  const blob = await response.blob();
  const fileName = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || `bugsnap-test-cases.${format}`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { fileName, sizeBytes: blob.size };
}

// ---- Phase 3: automation and test runs ----

export function fetchQaEnvironment(signal) {
  return request('/api/qa-agent/environment', { signal });
}

export function startQaEnvironment() {
  return request('/api/qa-agent/environment/start', { method: 'POST' });
}

export function stopQaEnvironment() {
  return request('/api/qa-agent/environment/stop', { method: 'POST' });
}

/** Approved test cases with their automation state and latest result. */
export async function fetchQaAutomation(filters, signal) {
  const body = await request(`/api/qa-agent/automation${filterQuery(filters)}`, { signal });
  return body.testCases;
}

/** AI step plans → compiled Playwright tests for approved test cases of one feature. */
export function generateQaAutomation(ids) {
  return request('/api/qa-agent/automation/generate', json('POST', { ids }));
}

export function fetchQaTestCaseAutomation(id, signal) {
  return request(`/api/qa-agent/test-cases/${encodeURIComponent(id)}/automation`, { signal });
}

export function qaScriptUrl(id) {
  return `${API_BASE_URL}/api/qa-agent/test-cases/${encodeURIComponent(id)}/automation/script.ts`;
}

export async function fetchQaRuns(signal) {
  const body = await request('/api/qa-agent/runs', { signal });
  return body.runs;
}

/** Starts a run; returns the queued run (it runs in the background). */
export function startQaRun({ testCaseIds, approveDestructive = [], executedBy = '' }) {
  return request('/api/qa-agent/runs', json('POST', { testCaseIds, approveDestructive, executedBy }));
}

export function fetchQaRun(id, signal) {
  return request(`/api/qa-agent/runs/${encodeURIComponent(id)}`, { signal });
}

export function cancelQaRun(id) {
  return request(`/api/qa-agent/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

/** Artifact URLs from the API are paths; this makes them absolute for <img>. */
export function qaArtifactUrl(path) {
  return `${API_BASE_URL}${path}`;
}

// ---- Phase 4: failure analysis and defects ----

export function analyzeQaFailure(runId, resultId) {
  return request(`/api/qa-agent/runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(resultId)}/analysis`, { method: 'POST' });
}

export function createQaDefect(runId, resultId, { override = false } = {}) {
  return request(`/api/qa-agent/runs/${encodeURIComponent(runId)}/results/${encodeURIComponent(resultId)}/defect`, json('POST', { override }));
}

// ---- Phase 5: execution reports, history, dashboard ----

async function downloadFile(path, fallbackName) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`);
  } catch {
    throw new ApiError(`Cannot reach the backend at ${API_BASE_URL}. Is it running?`);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error?.message || `Download failed with status ${response.status}`, response.status, { code: body?.error?.code });
  }
  const blob = await response.blob();
  const fileName = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { fileName, sizeBytes: blob.size };
}

export function fetchQaRunReport(id, signal) {
  return request(`/api/qa-agent/runs/${encodeURIComponent(id)}/report`, { signal });
}

/** @param {'pdf' | 'xlsx' | 'html' | 'json'} format */
export function downloadQaRunReport(id, format) {
  return downloadFile(`/api/qa-agent/runs/${encodeURIComponent(id)}/report.${format}`, `execution-report.${format}`);
}

export function fetchQaRunComparison(id, otherId, signal) {
  const query = otherId ? `?with=${encodeURIComponent(otherId)}` : '';
  return request(`/api/qa-agent/runs/${encodeURIComponent(id)}/compare${query}`, { signal });
}

export async function fetchQaHistory(featureId, signal) {
  const query = featureId ? `?featureId=${encodeURIComponent(featureId)}` : '';
  const body = await request(`/api/qa-agent/history${query}`, { signal });
  return body.runs;
}

export function fetchQaDashboard(signal) {
  return request('/api/qa-agent/dashboard', { signal });
}

// ---- Phase 6: orchestrated agent, failures, settings ----

export async function fetchQaAgentJobs(signal) {
  const body = await request('/api/qa-agent/agent/jobs', { signal });
  return body.jobs;
}

export function fetchQaAgentJob(id, signal) {
  return request(`/api/qa-agent/agent/jobs/${encodeURIComponent(id)}`, { signal });
}

export function startQaAgentJob({ featureId, executedBy = '', generate = 'if-none', analyseFailures = true }) {
  return request('/api/qa-agent/agent/jobs', json('POST', { featureId, executedBy, generate, analyseFailures }));
}

export function continueQaAgentJob(id, body = {}) {
  return request(`/api/qa-agent/agent/jobs/${encodeURIComponent(id)}/continue`, json('POST', body));
}

export function retryQaAgentJob(id) {
  return request(`/api/qa-agent/agent/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' });
}

export function cancelQaAgentJob(id) {
  return request(`/api/qa-agent/agent/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export function fetchQaFailures(classification, signal) {
  const query = classification ? `?classification=${encodeURIComponent(classification)}` : '';
  return request(`/api/qa-agent/failures${query}`, { signal });
}

export function fetchQaSettings(signal) {
  return request('/api/qa-agent/settings', { signal });
}

/** What the agent did after each local git commit (post-commit hook), newest first. */
export function fetchQaCommitTriggers(signal) {
  return request('/api/qa-agent/commit-triggers', { signal });
}

// ---- CI/CD pipelines (GitHub Actions; docs/QA_AGENT.md, "CI/CD pipeline") ----

/** Metrics, trend, recent commits, detected features and the CI settings. */
export function fetchQaCiDashboard(signal) {
  return request('/api/qa-agent/ci/dashboard', { signal });
}

/** Pipelines, newest first (summaries). */
export function fetchQaCiPipelines(branch, signal) {
  const query = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  return request(`/api/qa-agent/ci/pipelines${query}`, { signal });
}

export function fetchQaCiPipeline(id, signal) {
  return request(`/api/qa-agent/ci/pipelines/${encodeURIComponent(id)}`, { signal });
}

export function fetchQaCiPipelineReport(id, signal) {
  return request(`/api/qa-agent/ci/pipelines/${encodeURIComponent(id)}/report`, { signal });
}

export function cancelQaCiPipeline(id) {
  return request(`/api/qa-agent/ci/pipelines/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

/** @param {'html' | 'pdf' | 'xlsx' | 'json' | 'junit'} format */
export function downloadQaCiReport(id, format) {
  return downloadFile(`/api/qa-agent/ci/pipelines/${encodeURIComponent(id)}/report.${format}`, `qa-pipeline-report.${format === 'junit' ? 'xml' : format}`);
}

/** The approved tests as qa/catalog.json, to commit to the repository. */
export function downloadQaCiCatalog() {
  return downloadFile('/api/qa-agent/ci/catalog', 'catalog.json');
}

export function fetchQaCiCatalogPreview(signal) {
  return request('/api/qa-agent/ci/catalog/preview', { signal });
}

/** Imports finished pipelines from GitHub Actions artifacts. { checked, imported, skipped, errors } */
export function syncQaCiFromGithub() {
  return request('/api/qa-agent/ci/sync', { method: 'POST' });
}
