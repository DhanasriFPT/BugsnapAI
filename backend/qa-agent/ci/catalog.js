// CI/CD: the approved-test catalog, the file that carries approved tests from the BugSnap dashboard
// into the repository (qa/catalog.json), where CI runners read them.
//
// Why a file: CI runners start with an empty database. Test cases are approved by people in the
// dashboard; exporting them into the repository puts every change to the tests that CI runs through
// normal code review. CI never approves anything itself.
//
// What it holds: features (their analysis, used to map changes onto features) and APPROVED test cases
// whose automation passed validation for their current version, with the validated STEP PLAN, never
// compiled code. On import the plan is validated again and compiled by BugSnap, exactly as in the
// dashboard; a plan that fails validation is imported as failed_validation and cannot run.
//
// Secrets: test cases that look like they contain a real secret (private key, token, API key,
// credentials in a URL) are left out of the export and listed, because the file is committed.
// Pure: no database. The service (qaCiService) reads and writes the database.
import { redactDeep } from '../../ai/redact.js';
import { validatePlan } from '../automation/stepPlan.js';

export const CATALOG_FORMAT = 'bugsnap-qa-catalog';
export const CATALOG_VERSION = 1;
export const MAX_CATALOG_CASES = 2000;
const BLOCKING_SECRETS = ['private_key', 'token', 'api_key', 'url_credentials'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CASE_KEY = /^TC_[A-Z0-9]{1,20}_[0-9]{3,}$/;
const FEATURE_KEY = /^FEAT-[0-9]{3,}$/;

const featureEntry = (f) => ({
  id: f.id,
  featureKey: f.featureKey,
  name: f.name,
  description: f.description || '',
  acceptanceCriteria: (f.acceptanceCriteria || []).map((c) => ({ id: c.id, text: c.text })),
  requirementsSource: f.requirementsSource || 'person',
  changedFiles: (f.changedFiles || []).map((file) => ({ path: file.path, status: file.status })),
  impactedModules: f.impactedModules || [],
  relatedApis: f.relatedApis || [],
  uiPages: f.uiPages || [],
  riskLevel: f.risk?.level || f.riskLevel || 'medium',
});

const caseEntry = (c, script) => ({
  id: c.id,
  caseKey: c.caseKey,
  featureId: c.feature.id,
  version: c.version,
  scenario: c.scenario,
  scenarioType: c.scenarioType,
  module: c.module,
  title: c.title,
  description: c.description,
  preconditions: c.preconditions,
  testData: c.testData,
  steps: c.steps,
  expectedResult: c.expectedResult,
  priority: c.priority,
  severity: c.severity,
  testType: c.testType,
  tags: c.tags,
  automationFeasibility: c.automationFeasibility,
  manualReason: c.manualReason,
  requirementRefs: c.requirementRefs,
  destructive: c.destructive,
  approvedBy: c.approvedBy || 'person',
  approvedAt: c.approvedAt,
  automation:
    script && script.status === 'validated' && script.testCaseVersion === c.version
      ? { status: 'validated', mutating: Boolean(script.mutating), plan: { steps: script.plan.steps } }
      : null,
});

/**
 * @param {{ features: object[], cases: object[], scripts: Map<string, object>, source?: object, exportedAt?: string }} input
 *   features: full features; cases: test cases (any status); scripts: test case id → script
 */
export function buildCatalog({ features, cases, scripts, source = {}, exportedAt = new Date().toISOString() }) {
  const excluded = [];
  const testCases = [];
  for (const c of cases) {
    if (c.status !== 'approved') continue; // drafts never leave the dashboard
    const entry = caseEntry(c, scripts.get(c.id));
    const { counts } = redactDeep(entry);
    const found = BLOCKING_SECRETS.filter((type) => counts[type]);
    if (found.length) {
      excluded.push({ caseKey: c.caseKey, reason: `Looks like it contains a secret (${found.join(', ')}): remove it from the test case before exporting.` });
      continue;
    }
    testCases.push(entry);
  }
  const used = new Set(testCases.map((c) => c.featureId));
  return {
    catalog: {
      format: CATALOG_FORMAT,
      version: CATALOG_VERSION,
      exportedAt,
      source,
      features: features.filter((f) => used.has(f.id)).map(featureEntry),
      testCases: testCases.slice(0, MAX_CATALOG_CASES),
    },
    excluded,
  };
}

const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const strArray = (value, max) => Array.isArray(value) && value.length <= max && value.every((v) => typeof v === 'string');

/**
 * Checks a catalog read from the repository (untrusted: anyone who can open a pull request can edit
 * it). The import still goes through the database constraints, and plans are validated again.
 * @returns {{ catalog: object|null, errors: string[], warnings: string[] }}
 */
export function parseCatalog(raw) {
  const errors = [];
  const warnings = [];
  if (!isObject(raw) || raw.format !== CATALOG_FORMAT) return { catalog: null, errors: [`Not a ${CATALOG_FORMAT} file.`], warnings };
  if (raw.version !== CATALOG_VERSION) return { catalog: null, errors: [`Unsupported catalog version ${raw.version}.`], warnings };
  if (!Array.isArray(raw.features) || !Array.isArray(raw.testCases)) return { catalog: null, errors: ['features and testCases must be lists.'], warnings };
  if (raw.testCases.length > MAX_CATALOG_CASES) errors.push(`At most ${MAX_CATALOG_CASES} test cases.`);

  const features = [];
  const featureIds = new Set();
  raw.features.forEach((f, i) => {
    const at = `features[${i}]`;
    if (!isObject(f) || !UUID.test(f.id) || !FEATURE_KEY.test(f.featureKey) || typeof f.name !== 'string' || !f.name.trim()) {
      errors.push(`${at}: id, featureKey (FEAT-001) and name are required.`);
      return;
    }
    if (featureIds.has(f.id)) return errors.push(`${at}: duplicate feature id.`);
    featureIds.add(f.id);
    features.push({
      id: f.id,
      featureKey: f.featureKey,
      name: f.name.slice(0, 150),
      description: typeof f.description === 'string' ? f.description.slice(0, 5000) : '',
      acceptanceCriteria: Array.isArray(f.acceptanceCriteria)
        ? f.acceptanceCriteria.filter((c) => isObject(c) && typeof c.text === 'string').slice(0, 50).map((c, n) => ({ id: typeof c.id === 'string' ? c.id.slice(0, 20) : `AC-${n + 1}`, text: c.text.slice(0, 1000) }))
        : [],
      requirementsSource: ['person', 'commit_message', 'ai_inferred'].includes(f.requirementsSource) ? f.requirementsSource : 'person',
      changedFiles: Array.isArray(f.changedFiles) ? f.changedFiles.filter((x) => isObject(x) && typeof x.path === 'string').slice(0, 500).map((x) => ({ path: x.path.slice(0, 500), status: typeof x.status === 'string' ? x.status.slice(0, 20) : 'modified' })) : [],
      impactedModules: Array.isArray(f.impactedModules) ? f.impactedModules.filter((m) => isObject(m) && typeof m.name === 'string').slice(0, 200).map((m) => ({ name: m.name.slice(0, 200), kind: typeof m.kind === 'string' ? m.kind.slice(0, 20) : 'changed' })) : [],
      relatedApis: strArray(f.relatedApis, 300) ? f.relatedApis.map((a) => a.slice(0, 300)) : [],
      uiPages: Array.isArray(f.uiPages) ? f.uiPages.filter((p) => isObject(p) && typeof p.path === 'string').slice(0, 100).map((p) => ({ ...p, path: p.path.slice(0, 300) })) : [],
      riskLevel: ['low', 'medium', 'high', 'critical'].includes(f.riskLevel) ? f.riskLevel : 'medium',
    });
  });

  const testCases = [];
  const caseIds = new Set();
  const caseKeys = new Set();
  raw.testCases.slice(0, MAX_CATALOG_CASES).forEach((c, i) => {
    const at = `testCases[${i}]`;
    if (!isObject(c) || !UUID.test(c.id) || !CASE_KEY.test(c.caseKey) || !featureIds.has(c.featureId) || !Number.isInteger(c.version) || c.version < 1) {
      errors.push(`${at}: id, caseKey, a featureId listed under features and a positive version are required.`);
      return;
    }
    if (caseIds.has(c.id) || caseKeys.has(c.caseKey)) return errors.push(`${at}: duplicate test case ${c.caseKey}.`);
    caseIds.add(c.id);
    caseKeys.add(c.caseKey);
    if (!strArray(c.steps, 100) || !c.steps.length) return errors.push(`${c.caseKey}: steps must be a non-empty list of text.`);
    let automation = null;
    if (c.automation !== null && c.automation !== undefined) {
      if (!isObject(c.automation) || !isObject(c.automation.plan)) errors.push(`${c.caseKey}: automation must be null or { plan: { steps } }.`);
      else {
        const { steps, problems, mutating } = validatePlan(c.automation.plan, c.steps.length);
        automation = problems.length
          ? { status: 'failed_validation', plan: { steps }, mutating, problems: problems.slice(0, 20) }
          : { status: 'validated', plan: { steps }, mutating };
        if (problems.length) warnings.push(`${c.caseKey}: its step plan failed validation (${problems[0]}); it will not run.`);
        // The plan's own analysis decides whether it changes data, not the file.
        if (!problems.length && Boolean(c.automation.mutating) !== mutating) warnings.push(`${c.caseKey}: "mutating" in the file was corrected to ${mutating}.`);
      }
    }
    testCases.push({ ...c, automation });
  });
  return { catalog: errors.length ? null : { ...raw, features, testCases }, errors, warnings };
}
