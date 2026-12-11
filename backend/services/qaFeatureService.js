// AI QA Agent — features under test: detect changes, analyse their impact, store and edit features.
//
// Detected facts (changed files, impacted modules, related APIs and tests, risk estimate) always
// come from the repository, never from the client. What the feature should do comes from people:
// changed code alone does not describe the expected business behaviour, so anything missing is
// flagged for review instead of being guessed.
import { qaAutomationRepository, qaFeatureRepository, qaTestCaseRepository } from '../repositories/index.js';
import {
  validateDetection,
  validateFeatureCreate,
  validateFeatureUpdate,
} from '../validators/qaFeatureValidator.js';
import {
  diffBranches,
  diffCommit,
  diffWorkingTree,
  getRepositoryStatus,
  listRepositoryFiles,
  readRepositoryFile,
  MAX_CHANGED_FILES,
} from '../qa-agent/git/gitClient.js';
import { analyzeImpact } from '../qa-agent/featureAnalyzer/impactAnalyzer.js';
import { findMissingRequirements } from '../qa-agent/featureAnalyzer/requirements.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertValidId(id) {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid feature ID.');
}

const notFound = (id) => new NotFoundError(`Feature ${id} was not found.`);

/** Repository overview; { available: false, message } when git or the folder is unavailable. */
export async function getRepository() {
  try {
    return await getRepositoryStatus();
  } catch (error) {
    if (error.code === 'GIT_UNAVAILABLE') return { available: false, message: error.message };
    throw error;
  }
}

async function changedFilesFor(detection) {
  switch (detection.source) {
    case 'git_commit':
      return diffCommit(detection.commit);
    case 'git_branch':
      return diffBranches(detection.base, detection.head);
    case 'git_working_tree':
      return diffWorkingTree();
    case 'changed_files': {
      const repoFiles = new Set(await listRepositoryFiles());
      const unknown = detection.files.filter((file) => !repoFiles.has(file));
      if (unknown.length) {
        throw new ValidationError(
          unknown.slice(0, 10).map((file) => ({ field: 'detection.files', message: `"${file}" is not a file in the repository.` }))
        );
      }
      return {
        gitRef: { files: detection.files },
        files: detection.files.map((file) => ({ path: file, status: 'listed', additions: null, deletions: null })),
        totalFiles: detection.files.length,
        commits: [],
      };
    }
    default:
      throw new AppError(400, 'Unknown detection source.');
  }
}

// A readable feature name suggestion: the commit subject, or the compared branch name.
function suggestName(detection, diff) {
  if (detection.source === 'git_commit') return diff.commits[0]?.subject?.slice(0, 150) || '';
  if (detection.source === 'git_branch') {
    const branch = detection.head.split('/').pop().replace(/[-_]+/g, ' ').trim();
    return branch ? branch.charAt(0).toUpperCase() + branch.slice(1) : '';
  }
  return '';
}

/** Runs detection and impact analysis without saving anything. */
async function runDetection(detection) {
  const diff = await changedFilesFor(detection);
  if (diff.files.length === 0) {
    const what = {
      git_commit: 'This commit changes no files.',
      git_branch: 'The compare branch has no changes since it split from the base branch.',
      git_working_tree: 'There are no uncommitted changes in the repository.',
    }[detection.source];
    throw new ValidationError([{ field: 'detection', message: what || 'No changed files were found.' }]);
  }
  const repoFiles = await listRepositoryFiles();
  const impact = analyzeImpact(diff.files, { files: repoFiles, readFile: readRepositoryFile });
  return {
    source: detection.source,
    gitRef: diff.gitRef,
    changedFiles: diff.files,
    totalChangedFiles: diff.totalFiles,
    truncated: diff.totalFiles > MAX_CHANGED_FILES,
    commits: diff.commits,
    impactedModules: impact.modules,
    relatedApis: impact.relatedApis,
    uiPages: impact.uiPages,
    relatedTests: impact.relatedTests,
    risk: impact.risk,
    suggestedName: suggestName(detection, diff),
  };
}

/** POST /api/qa-agent/features/detect — preview of what a change affects. */
export async function detectChanges(body) {
  return runDetection(validateDetection(body));
}

/** Risk fields: a person's choice wins over the estimate; both are kept. */
function riskFields(estimate, chosenLevel) {
  if (chosenLevel) {
    return { riskLevel: chosenLevel, riskEstimate: estimate?.level ?? null, riskReasons: estimate?.reasons ?? [], riskSetBy: 'person' };
  }
  if (estimate) {
    return { riskLevel: estimate.level, riskEstimate: estimate.level, riskReasons: estimate.reasons, riskSetBy: 'estimate' };
  }
  // A manual feature with no changed files: nothing to estimate from.
  return {
    riskLevel: 'medium',
    riskEstimate: null,
    riskReasons: ['No changed files to estimate from: set the risk level yourself.'],
    riskSetBy: 'estimate',
  };
}

const EMPTY_DETECTION = {
  source: 'manual', gitRef: {}, changedFiles: [], impactedModules: [], relatedApis: [], uiPages: [], relatedTests: [],
};

const REQUIREMENT_FIELDS = ['description', 'requirements', 'acceptanceCriteria', 'testingScope'];

/**
 * POST /api/qa-agent/features
 * @param {object} [internal] - set by the backend only, never from a request:
 *   requirementsSource "commit_message" when the commit hook took the requirements from the message.
 */
export async function createFeature(body, { requirementsSource = 'person' } = {}) {
  const { data, detection } = validateFeatureCreate(body);
  const detected = detection ? await runDetection(detection) : null;
  const facts = detected
    ? {
        source: detected.source,
        gitRef: detected.gitRef,
        changedFiles: detected.changedFiles,
        impactedModules: detected.impactedModules,
        relatedApis: detected.relatedApis,
        uiPages: detected.uiPages,
        relatedTests: detected.relatedTests,
      }
    : EMPTY_DETECTION;
  const feature = { ...data, ...facts, requirementsSource };
  return qaFeatureRepository.create({
    ...feature,
    ...riskFields(detected?.risk, data.riskLevel),
    missingRequirements: findMissingRequirements(feature),
  });
}

const NO_CASES = { total: 0, approved: 0, needsReview: 0 };

export async function listFeatures() {
  const [features, counts] = await Promise.all([qaFeatureRepository.list(), qaTestCaseRepository.countsByFeature()]);
  return features.map((feature) => ({ ...feature, testCases: counts.get(feature.id) || NO_CASES }));
}

export async function getFeature(id) {
  assertValidId(id);
  const feature = await qaFeatureRepository.findById(id);
  if (!feature) throw notFound(id);
  return feature;
}

/**
 * PUT /api/qa-agent/features/:id. A person editing the requirements makes them the person's;
 * the agent passes requirementsSource "ai_inferred" when it writes inferred requirements.
 */
export async function updateFeature(id, body, { requirementsSource = 'person' } = {}) {
  assertValidId(id);
  const changes = validateFeatureUpdate(body);
  const current = await qaFeatureRepository.findById(id);
  if (!current) throw notFound(id);

  const values = { ...changes };
  if (REQUIREMENT_FIELDS.some((field) => field in changes)) values.requirementsSource = requirementsSource;
  const next = { ...current, ...values };
  delete values.riskLevel;
  if ('riskLevel' in changes) {
    const estimate = current.risk.estimate ? { level: current.risk.estimate, reasons: current.risk.reasons } : null;
    Object.assign(values, riskFields(estimate, changes.riskLevel));
  }
  values.missingRequirements = findMissingRequirements(next);
  const updated = await qaFeatureRepository.update(id, values);
  if (!updated) throw notFound(id);
  return updated;
}

/** POST /api/qa-agent/features/:id/redetect — re-runs detection with the feature's stored git input. */
export async function redetectFeature(id) {
  const current = await getFeature(id);
  if (current.source === 'manual') {
    throw new AppError(409, 'This feature was entered by hand: there are no changes to detect again.', undefined, { code: 'NOTHING_TO_DETECT' });
  }
  const detection = { source: current.source };
  if (current.source === 'git_commit') detection.commit = current.gitRef.commit;
  if (current.source === 'git_branch') Object.assign(detection, { base: current.gitRef.base, head: current.gitRef.head });
  if (current.source === 'changed_files') detection.files = current.gitRef.files;

  const detected = await runDetection(detection);
  const facts = {
    gitRef: detected.gitRef,
    changedFiles: detected.changedFiles,
    impactedModules: detected.impactedModules,
    relatedApis: detected.relatedApis,
    uiPages: detected.uiPages,
    relatedTests: detected.relatedTests,
  };
  const keepPersonRisk = current.risk.setBy === 'person' ? current.risk.level : undefined;
  return qaFeatureRepository.update(id, {
    ...facts,
    ...riskFields(detected.risk, keepPersonRisk),
    missingRequirements: findMissingRequirements({ ...current, ...facts }),
  });
}

export async function deleteFeature(id) {
  assertValidId(id);
  // Approved test cases are reviewed work: they are never deleted as a side effect.
  const approved = await qaTestCaseRepository.countApprovedForFeature(id);
  if (approved > 0) {
    throw new AppError(409, `This feature has ${approved} approved test case${approved === 1 ? '' : 's'}. Reopen or move them before deleting the feature.`, undefined, {
      code: 'FEATURE_HAS_APPROVED_TEST_CASES',
    });
  }
  const deleted = await qaFeatureRepository.remove(id);
  if (!deleted) throw notFound(id);
}

/** GET /api/qa-agent/overview — real numbers only. */
export async function getOverview() {
  const [features, recent, repository, testCases, automation, defects] = await Promise.all([
    qaFeatureRepository.stats(),
    listFeatures().then((list) => list.slice(0, 5)),
    getRepository(),
    qaTestCaseRepository.stats(),
    qaAutomationRepository.stats(),
    qaAutomationRepository.defectStats(),
  ]);
  return {
    features,
    testCases,
    automation,
    defects,
    recentFeatures: recent,
    repository: repository.available
      ? { available: true, repository: repository.repository, currentBranch: repository.currentBranch, uncommittedChanges: repository.uncommittedChanges }
      : repository,
  };
}
