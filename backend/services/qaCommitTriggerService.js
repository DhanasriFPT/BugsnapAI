// AI QA Agent: runs the related, already-approved tests automatically after a git commit.
//
// The local post-commit hook (scripts/qa-commit-trigger.js) sends the new commit's ID here. The
// commit is then, in the background and one commit at a time:
//   1. analysed like any QA feature (changed files, modules, API routes, UI pages) and saved as a
//      feature. Its description and acceptance criteria come from the commit message only;
//   1b. the agent is started for that feature (qaAgentService). Fully automatic mode
//      (QA_AGENT_AUTONOMOUS, the default): it infers the requirements with the AI when the message
//      has no "Acceptance:" section, then generates, approves, automates, runs and reports without a
//      person, waiting by itself when the AI quota is used up. Otherwise only with an "Acceptance:"
//      section, and it waits for a person to approve the generated DRAFT test cases;
//   2. compared with the other features: those that share a changed file, module, API or page are
//      "related" (see qa-agent/commitTrigger/relatedCases.js);
//   3. their approved test cases with validated automation that do not change data are run on the
//      isolated QA instance, exactly like a run started from the dashboard.
// Related tests (step 3) never include data-changing test cases: those need a person to approve them
// for a run. In fully automatic mode the agent's own approvals are labelled "agent" everywhere.
//
// Nothing here needs a person to keep going: a commit made while the backend is down is queued by the
// hook (scripts/qa-commit-trigger.js) and sent when the backend starts; a commit the backend was
// processing when it stopped is processed again from where it got to; busy runs are waited for.
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config/env.js';
import {
  qaAutomationRepository,
  qaCommitTriggerRepository,
  qaFeatureRepository,
  qaTestCaseRepository,
} from '../repositories/index.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { resolveCommit, runGit } from '../qa-agent/git/gitClient.js';
import { findRelatedFeatures, selectRunnableCases } from '../qa-agent/commitTrigger/relatedCases.js';
import { parseCommitMessage } from '../qa-agent/commitTrigger/commitMessage.js';
import { startAutonomousJob, startJob } from './qaAgentService.js';
import { createFeature } from './qaFeatureService.js';
import { settleStaleRuns, startRun } from './qaExecutionService.js';
import { readiness } from './qaAutomationService.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const FINISHED_RUN = new Set(['passed', 'failed', 'error', 'cancelled']);

// Overridable in tests only, so a waiting trigger can be checked without waiting minutes.
export const timing = {
  busyRetryMs: 15_000, // another run is in progress: try again after this long (as long as it takes)
  busyGiveUpMs: 30 * 60_000, // agent runs a person continues (not fully automatic): give up starting after this long
  pollMs: 3_000, // how often a started run is checked
  pendingCheckMs: 60_000, // how often the hook's queue of commits made while the backend was down is checked
};

/** Commits the hook could not send (backend down), one JSON object per line; inside the .git folder. */
export const PENDING_FILE = 'bugsnap-qa-pending.jsonl';

const log = (message) => console.log(`[BugSnap AI] QA commit trigger: ${message}`);
const warn = (message) => console.warn(`[BugSnap AI] QA commit trigger: ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One commit at a time: commits made in quick succession are processed in order. */
let queue = Promise.resolve();
/** Agent runs still being started (they wait for a busy agent outside the queue). */
const starting = new Set();
/** Trigger IDs this backend process is working on. */
const working = new Set();

function validate(body) {
  const errors = [];
  const commit = typeof body?.commit === 'string' ? body.commit.trim() : '';
  if (!COMMIT_PATTERN.test(commit)) errors.push({ field: 'commit', message: 'Commit: a commit ID of 7 to 40 hexadecimal characters.' });
  let branch = body?.branch ?? null;
  if (branch !== null) {
    branch = typeof branch === 'string' ? branch.trim() : branch;
    if (branch === '' || branch === 'HEAD') branch = null; // detached HEAD: no branch
    else if (typeof branch !== 'string' || !BRANCH_PATTERN.test(branch)) {
      errors.push({ field: 'branch', message: 'Branch: at most 200 letters, digits or . _ / - characters.' });
    }
  }
  if (errors.length) throw new ValidationError(errors);
  return { commit: commit.toLowerCase(), branch };
}

function assertEnabled() {
  if (!config.qaAgent.commitTrigger.enabled) {
    throw new AppError(409, 'Commit triggers are turned off (QA_COMMIT_TRIGGER_ENABLED=false in backend/.env).', undefined, {
      code: 'COMMIT_TRIGGER_DISABLED',
    });
  }
  if (config.qaAgent.executionDisabled) {
    throw new AppError(409, 'This backend is itself a QA instance: it does not take commit triggers.', undefined, {
      code: 'COMMIT_TRIGGER_DISABLED',
    });
  }
}

/**
 * POST /api/qa-agent/commit-trigger { commit, branch? }
 * @returns {{ trigger: object, created: boolean }} created=false when this commit was already received
 */
export async function triggerCommit(body, { fromQueue = false } = {}) {
  assertEnabled();
  const request = validate(body);
  // A commit the hook queued earlier (e.g. while the backend was still starting) is received now too.
  if (!fromQueue) receivePendingCommits().catch((error) => warn(`could not receive queued commits: ${error.message}`));
  const sha = await resolveCommit(request.commit, 'commit'); // 400 when it is not a commit of this repository
  const existing = await qaCommitTriggerRepository.findByCommit(sha);
  if (existing) return { trigger: existing, created: false };

  const [shortSha, subject] = (await runGit(['log', '-1', '--format=%h%x1f%s', sha])).replace(/\n$/, '').split('\x1f');
  const trigger = await qaCommitTriggerRepository.create({
    commit: sha,
    shortSha,
    subject: (subject || '').slice(0, 300),
    branch: request.branch,
  });
  // Two hooks for the same commit at once: the other request stored it first.
  if (!trigger) return { trigger: await qaCommitTriggerRepository.findByCommit(sha), created: false };

  log(`${trigger.triggerKey} received for ${shortSha} "${trigger.subject}"${request.branch ? ` on ${request.branch}` : ''}.`);
  enqueue(trigger);
  return { trigger, created: true };
}

/** Adds a trigger to the one-at-a-time background queue. */
function enqueue(trigger) {
  working.add(trigger.id);
  queue = queue
    .then(() => processTrigger(trigger))
    .catch((error) => warn(`${trigger.triggerKey} stopped unexpectedly: ${error.message}`))
    .finally(() => working.delete(trigger.id));
}

/**
 * The whole background job of one trigger; every outcome ends in a final status with a message.
 * Also continues a trigger a stopped backend left unfinished: its feature, agent run and test run are
 * reused rather than created again.
 */
async function processTrigger(trigger) {
  const update = (values) => qaCommitTriggerRepository.update(trigger.id, values);
  try {
    await update({ status: 'analysing', message: 'Analysing the changed files.' });

    // 1. The commit as a QA feature. What it should do comes only from the commit message: its body
    // is the description, its "Acceptance:" items the acceptance criteria. Nothing is made up, so a
    // commit with an empty body cannot have test cases generated until a person adds requirements.
    const body = await runGit(['log', '-1', '--format=%b', trigger.commit]);
    const written = parseCommitMessage(body);
    let feature = trigger.feature ? await qaFeatureRepository.findById(trigger.feature.id) : null;
    if (!feature) {
      try {
        feature = await createFeature(
          {
            name: `Commit ${trigger.shortSha}: ${trigger.subject || '(no message)'}`.slice(0, 150),
            description: written.description,
            acceptanceCriteria: written.criteria,
            detection: { source: 'git_commit', commit: trigger.commit },
          },
          { requirementsSource: written.criteria.length ? 'commit_message' : 'person' }
        );
      } catch (error) {
        if (error instanceof ValidationError) {
          const reason = error.details?.map((detail) => detail.message).join(' ') || error.message;
          log(`${trigger.triggerKey} skipped: ${reason}`);
          await update({ status: 'skipped', message: reason });
          return;
        }
        throw error;
      }
    }
    await update({ featureId: feature.id });

    // 1b. New test cases for the change itself, started beside the related tests below.
    //   Fully automatic (QA_AGENT_AUTONOMOUS): requirements from the "Acceptance:" section, otherwise
    //   the agent run's first stage infers them from the diff with the AI; then it runs the whole
    //   pipeline without a person (waiting by itself when the AI quota is used up).
    //   Otherwise: only with an "Acceptance:" section, and the agent waits for a person's approval.
    const autonomous = config.qaAgent.autonomous;
    let note = '';
    let inferFromCommit = null;
    if (written.criteria.length) {
      note = `${written.criteria.length} acceptance criteria found in the commit message${written.truncated ? ' (some were shortened)' : ''}.`;
    } else if (autonomous) {
      note = 'No "Acceptance:" section in the commit message: the agent infers the requirements from the code change with the AI first.';
      inferFromCommit = { commit: trigger.commit, shortSha: trigger.shortSha, subject: trigger.subject };
    } else {
      await update({ agentNote: 'No "Acceptance:" section in the commit message: no test cases were generated.' });
    }
    if (note && !trigger.agentJob) {
      const pending = startAgentFor(trigger, feature, note, autonomous, inferFromCommit).finally(() => starting.delete(pending));
      starting.add(pending);
    }

    // 2. Features related to the commit. Only features with test cases can contribute any.
    const counts = await qaTestCaseRepository.countsByFeature();
    const candidates = (await qaFeatureRepository.list()).filter((f) => f.id !== feature.id && counts.get(f.id)?.approved > 0);
    const full = (await Promise.all(candidates.map((f) => qaFeatureRepository.findById(f.id)))).filter(Boolean);
    const related = findRelatedFeatures(feature, full);
    const matchedFeatures = related.map(({ feature: f, reasons }) => ({ id: f.id, featureKey: f.featureKey, name: f.name, reasons }));

    // 3. Their test cases that may run without a person.
    const cases = (await Promise.all(related.map(({ feature: f }) => qaTestCaseRepository.list({ featureId: f.id, status: 'approved' })))).flat();
    const scripts = cases.length ? await qaAutomationRepository.scriptsFor(cases.map((c) => c.id)) : new Map();
    const { selected, leftOut } = selectRunnableCases(
      cases,
      (testCase) => readiness(testCase, scripts.get(testCase.id)),
      config.qaAgent.execution.maxCasesPerRun
    );
    await update({ matchedFeatures, testCases: selected, leftOut });

    if (!selected.length) {
      const next = autonomous
        ? `The agent run for ${feature.featureKey} tests the change itself.`
        : written.criteria.length
          ? `New test cases for ${feature.featureKey} are generated from the commit's acceptance criteria and wait for your approval.`
          : `${feature.featureKey} was added under Features: add its requirements, or an "Acceptance:" section to the commit message, to generate test cases for it.`;
      const message = !related.length
        ? `No existing feature with approved test cases shares a changed file, module, API or page with this commit. ${next}`
        : `${related.length} related feature(s) found, but none of their approved test cases can run unattended (see "Left out"). ${next}`;
      log(`${trigger.triggerKey}: no tests to run. ${message}`);
      await update({ status: 'no_related_tests', message });
      return;
    }

    // 4. Run them; wait while another run uses the QA instance. After a restart: the run it had
    //    started, unless the restart cut it short before any test reported a result.
    log(`${trigger.triggerKey}: ${related.length} related feature(s), running ${selected.length} test case(s), ${leftOut.length} left out.`);
    let run = trigger.run ? await qaAutomationRepository.findRun(trigger.run.id) : null;
    if (run && FINISHED_RUN.has(run.status) && run.status !== 'cancelled' && run.totals.passed + run.totals.failed === 0) run = null;
    if (!run) run = await startWhenFree(trigger, selected, update);
    await update({ status: 'running', runId: run.id, message: `${run.runKey} is running ${selected.length} test case(s).` });

    // 5. Wait for the result.
    const finished = await waitForRun(run.id);
    const totals = finished.totals || {};
    const summary = [['passed', 'passed'], ['failed', 'failed'], ['skipped', 'skipped'], ['errors', 'error(s)']]
      .filter(([key]) => Number.isFinite(totals[key]) && totals[key] > 0)
      .map(([key, label]) => `${totals[key]} ${label}`)
      .join(', ');
    const message = `${finished.runKey} ${finished.status}${summary ? `: ${summary}` : ''}.`;
    log(`${trigger.triggerKey} finished. ${message}`);
    await update({ status: 'completed', message });
  } catch (error) {
    warn(`${trigger.triggerKey} failed: ${error.message}`);
    await update({ status: 'failed', message: error.message.slice(0, 1000) }).catch((saveError) =>
      warn(`${trigger.triggerKey}: could not save the failure: ${saveError.message}`)
    );
  }
}

/** Starts the related tests, waiting as long as another test run uses the QA instance (runs have their own time limit). */
async function startWhenFree(trigger, selected, update) {
  let waiting = false;
  for (;;) {
    try {
      return await startRun({
        testCaseIds: selected.map((c) => c.id),
        executedBy: 'Commit hook',
        testSuite: `Commit ${trigger.shortSha}${trigger.subject ? `: ${trigger.subject}` : ''}`.slice(0, 200),
      });
    } catch (error) {
      if (error.code !== 'RUN_IN_PROGRESS') throw error; // environment unavailable, not ready...: failed with its message
      if (!waiting) {
        waiting = true;
        log(`${trigger.triggerKey}: another test run is in progress, waiting for it to finish.`);
        await update({ status: 'waiting', message: 'Another test run is in progress: these tests start when it finishes.' });
      }
      await sleep(timing.busyRetryMs);
    }
  }
}

async function waitForRun(runId) {
  // The run has its own timeout (QA_AGENT_RUN_TIMEOUT_MS), plus time to start the QA instance.
  const limit = Date.now() + config.qaAgent.execution.runTimeoutMs + config.qaAgent.environment.startTimeoutMs + 5 * 60_000;
  for (;;) {
    const run = await qaAutomationRepository.findRun(runId);
    if (!run) throw new Error('The test run was deleted before it finished.');
    if (FINISHED_RUN.has(run.status)) return run;
    if (Date.now() > limit) throw new Error(`${run.runKey} did not finish in time; open it under Runs.`);
    await sleep(timing.pollMs);
  }
}

/**
 * Starts the agent for the commit's feature. Waits (outside the commit queue) while another agent run
 * is working; never fails the commit's own result: problems are written to the trigger's agent note.
 */
async function startAgentFor(trigger, feature, note, autonomous, inferFromCommit = null) {
  const save = (values) =>
    qaCommitTriggerRepository.update(trigger.id, values).catch((error) => warn(`${trigger.triggerKey}: could not save the agent state: ${error.message}`));
  const giveUpAt = Date.now() + timing.busyGiveUpMs;
  let waiting = false;
  for (;;) {
    try {
      const job = autonomous
        ? await startAutonomousJob(feature.id, 'Commit hook', { inferFromCommit })
        : await startJob({ featureId: feature.id, executedBy: 'Commit hook', generate: 'if-none' });
      // Fully automatic runs never wait here: behind another agent run they are queued and start by themselves.
      const queued = job.status === 'waiting';
      log(`${trigger.triggerKey}: ${queued ? 'queued' : 'started'} ${job.jobKey} for ${feature.featureKey}${autonomous ? ' (fully automatic)' : ''}. ${note}`);
      const next = autonomous
        ? `${job.jobKey} ${queued ? 'is queued behind another agent run and then ' : ''}${inferFromCommit ? 'infers the requirements, ' : ''}generates, approves, automates and runs the test cases, creates bugs for product defects and writes the report, without a person.`
        : `${job.jobKey} generates draft test cases; approve them in the Test Case Repository, then press Continue in the Live Execution Monitor.`;
      await save({ agentJobId: job.id, agentNote: `${note} ${next}` });
      return;
    } catch (error) {
      if (error.code !== 'AGENT_BUSY' || Date.now() >= giveUpAt) {
        const reason = error.code === 'AGENT_BUSY' ? `Another agent run kept working for ${Math.round(timing.busyGiveUpMs / 60_000)} minutes.` : error.message;
        warn(`${trigger.triggerKey}: the agent run for ${feature.featureKey} did not start: ${reason}`);
        await save({ agentNote: `${note} The agent run did not start: ${reason} Start it for ${feature.featureKey} from the Live Execution Monitor.` });
        return;
      }
      if (!waiting) {
        waiting = true;
        await save({ agentNote: `${note} Another agent run is working: this one starts when it pauses or finishes.` });
      }
      await sleep(timing.busyRetryMs);
    }
  }
}

/** GET /api/qa-agent/commit-triggers */
export async function listTriggers() {
  return {
    enabled: config.qaAgent.commitTrigger.enabled && !config.qaAgent.executionDisabled,
    autonomous: config.qaAgent.autonomous,
    triggers: await qaCommitTriggerRepository.list(50),
  };
}

/** GET /api/qa-agent/commit-triggers/:id */
export async function getTrigger(id) {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new AppError(400, 'Invalid commit trigger ID.');
  const trigger = await qaCommitTriggerRepository.findById(id);
  if (!trigger) throw new NotFoundError(`Commit trigger ${id} was not found.`);
  const run = trigger.run ? await qaAutomationRepository.findRun(trigger.run.id) : null;
  return { ...trigger, run: run ? { ...trigger.run, totals: run.totals } : trigger.run };
}

/**
 * At backend start, so no commit needs a person:
 *   1. triggers the previous backend process left unfinished are processed again, from where they got to;
 *   2. commits the hook queued while the backend was down (PENDING_FILE) are received now.
 */
export async function recoverCommitTriggers() {
  if (!config.qaAgent.commitTrigger.enabled || config.qaAgent.executionDisabled) return;
  await settleStaleRuns(); // runs the stopped backend left "running" have ended
  const unfinished = await qaCommitTriggerRepository.listUnfinished();
  for (const trigger of unfinished) {
    log(`${trigger.triggerKey} (${trigger.shortSha}) was unfinished when the backend stopped: processing it again.`);
    enqueue(trigger);
  }
  await receivePendingCommits();
  // Also later: a hook that could not reach this backend while it was starting (or restarting) queued
  // its commit after the check above. Checking is one rename attempt, so a minute costs nothing.
  clearInterval(pendingTimer);
  pendingTimer = setInterval(() => {
    receivePendingCommits().catch((error) => warn(`could not receive queued commits: ${error.message}`));
  }, timing.pendingCheckMs);
  pendingTimer.unref?.();
}

let pendingTimer = null;

/**
 * Receives the commits the hook queued while the backend was unreachable, in commit order. The file is
 * renamed before it is read, so a hook writing at the same moment starts a new one; a commit that cannot
 * be received (e.g. no longer in the repository) is logged and dropped, one that is already known is skipped.
 * @returns {Promise<number>} commits received
 */
export async function receivePendingCommits() {
  if (!config.qaAgent.commitTrigger.enabled || config.qaAgent.executionDisabled) return 0;
  let file;
  try {
    file = path.resolve(config.qaAgent.repoDir, (await runGit(['rev-parse', '--git-path', PENDING_FILE])).trim());
  } catch (error) {
    warn(`could not locate the queue of commits made while the backend was down: ${error.message}`);
    return 0;
  }
  const taken = `${file}.${process.pid}.receiving`;
  try {
    await fs.rename(file, taken);
  } catch (error) {
    if (error.code !== 'ENOENT') warn(`could not read ${file}: ${error.message}`);
    return 0;
  }
  const lines = (await fs.readFile(taken, 'utf8')).split(/\r?\n/).filter((line) => line.trim());
  let received = 0;
  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      warn(`skipped an unreadable line in ${PENDING_FILE}.`);
      continue;
    }
    try {
      const { created } = await triggerCommit({ commit: entry.commit, branch: entry.branch ?? null }, { fromQueue: true });
      if (created) received += 1;
    } catch (error) {
      warn(`queued commit ${String(entry.commit).slice(0, 12)} was not received: ${error.message}`);
    }
  }
  await fs.rm(taken, { force: true });
  if (received) log(`${received} commit(s) made while the backend was down received from the hook's queue.`);
  return received;
}

/** For tests: resolves when every received commit has been processed. */
export async function idle() {
  await queue;
  await Promise.all([...starting]);
}

export const isWorking = (id) => working.has(id);
