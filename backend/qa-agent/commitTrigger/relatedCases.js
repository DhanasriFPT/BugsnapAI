// Which existing test cases a commit should run.
//
// A commit is analysed like any QA feature (changed files, modules, API routes, UI pages). Its test
// cases are the ones of OTHER features that share a strong signal with it:
//   - the same changed file,
//   - the same changed module (one module per source file),
//   - the same affected API route,
//   - the same affected UI page.
// Only "depending on the same code" is not enough: in a larger change that would select almost
// everything. Of those features' test cases, only approved cases with validated automation that do
// not change data are run; everything else is listed with the reason it was left out.
// Pure functions: no database, no git, so the selection can be unit-tested.

// Modules that are not one specific file: sharing them says little about a feature.
const CATCH_ALL_MODULES = new Set(['Database · migrations', 'Frontend · build configuration']);

const pathsOf = (feature) => new Set((feature.changedFiles || []).map((file) => file.path).filter(Boolean));
const changedModulesOf = (feature) =>
  new Set((feature.impactedModules || []).filter((m) => m.kind === 'changed' && !CATCH_ALL_MODULES.has(m.name)).map((m) => m.name));
const apisOf = (feature) => new Set(feature.relatedApis || []);
const pagesOf = (feature) => new Set((feature.uiPages || []).map((page) => page.path).filter(Boolean));

const shared = (a, b) => [...a].filter((value) => b.has(value));
const list = (values, max = 3) => values.slice(0, max).join(', ') + (values.length > max ? ` and ${values.length - max} more` : '');

/**
 * @param {object} commit - the commit analysed as a feature (changedFiles, impactedModules, relatedApis, uiPages)
 * @param {object[]} features - other features with their stored analysis
 * @returns {Array<{ feature: object, reasons: string[] }>} features sharing a strong signal with the commit
 */
export function findRelatedFeatures(commit, features) {
  const signals = { paths: pathsOf(commit), modules: changedModulesOf(commit), apis: apisOf(commit), pages: pagesOf(commit) };
  const related = [];
  for (const feature of features) {
    if (feature.id === commit.id) continue;
    const reasons = [];
    const files = shared(signals.paths, pathsOf(feature));
    if (files.length) reasons.push(`same changed file: ${list(files)}`);
    // A shared file already implies its module: the module is only a reason on its own.
    const modules = files.length ? [] : shared(signals.modules, changedModulesOf(feature));
    if (modules.length) reasons.push(`same changed module: ${list(modules)}`);
    const apis = shared(signals.apis, apisOf(feature));
    if (apis.length) reasons.push(`same API: ${list(apis)}`);
    const pages = shared(signals.pages, pagesOf(feature));
    if (pages.length) reasons.push(`same page: ${list(pages)}`);
    if (reasons.length) related.push({ feature, reasons });
  }
  return related;
}

/**
 * Splits the related features' test cases into the ones a commit may run unattended and the rest.
 * @param {object[]} cases - test cases of the related features
 * @param {(testCase: object) => { runnable: boolean, blocker: string, needsApproval: boolean }} readinessOf
 * @param {number} maxCases - most cases one run may hold
 */
export function selectRunnableCases(cases, readinessOf, maxCases) {
  const selected = [];
  const leftOut = [];
  for (const testCase of cases) {
    const state = readinessOf(testCase);
    if (testCase.status !== 'approved') continue; // drafts are not "tests" yet: not listed
    if (!state.runnable) leftOut.push({ id: testCase.id, caseKey: testCase.caseKey, reason: state.blocker });
    else if (state.needsApproval) {
      leftOut.push({ id: testCase.id, caseKey: testCase.caseKey, reason: 'Changes data: runs only when a person approves it for a run.' });
    } else if (selected.length >= maxCases) {
      leftOut.push({ id: testCase.id, caseKey: testCase.caseKey, reason: `More than ${maxCases} related test cases: not in this run.` });
    } else {
      selected.push({ id: testCase.id, caseKey: testCase.caseKey });
    }
  }
  return { selected, leftOut };
}
