#!/usr/bin/env node
// BugSnap AI QA Agent: the CI/CD command (run by .github/workflows/qa-agent.yml, or locally).
//
//   node scripts/qa-ci.js wait             wait until the BugSnap backend answers (bounded)
//   node scripts/qa-ci.js import-catalog   import qa/catalog.json into the CI runner's empty database
//   node scripts/qa-ci.js run              run the pipeline for this event and publish the results
//
// "run" reads the GitHub Actions event (GITHUB_EVENT_NAME / GITHUB_EVENT_PATH), or, outside GitHub,
// --head <commit> [--base <commit>] [--mode impacted|pull_request|integration|release|full]. It:
//   1. skips a branch push that an open pull request already covers (the pull_request event tests it),
//   2. reads the quality gates from the pull request's TARGET branch (a PR cannot weaken its own gate),
//   3. fetches the previous relevant pipeline's results from GitHub (for the regression comparison),
//   4. starts the pipeline on the QA Agent (POST /api/qa-agent/ci/pipelines; bounded retries),
//   5. follows its stages until it finishes,
//   6. downloads the reports (HTML, PDF, Excel, JSON, JUnit XML), the bundle and the evidence files
//      into --out (default qa-agent-results) for the workflow to upload as an artifact,
//   7. writes the job summary and the pull request comment (GITHUB_TOKEN), records the publication,
//   8. exits 1 when the enforced quality gate is FAILED or BLOCKED, 0 otherwise.
// If the agent cannot be reached or the pipeline fails, nothing is invented: the step fails as BLOCKED
// with the reason, and no test result is written.
//
// Environment: BUGSNAP_QA_URL (default http://localhost:5000), GITHUB_TOKEN (optional: comments,
// previous results, push de-duplication), QA_CI_COMMENT=false to never comment.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipelineRequestFromGithub } from '../backend/qa-agent/ci/githubEvent.js';
import { createGithubClient } from '../backend/qa-agent/ci/githubApi.js';
import { parseGateConfig } from '../backend/qa-agent/ci/qualityGate.js';

const SHA = /^[0-9a-f]{40}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message) => console.log(`[BugSnap QA CI] ${message}`);

function parseArgs(argv) {
  const [command = 'run', ...rest] = argv;
  const options = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const match = /^--([a-z-]+)$/.exec(rest[i]);
    if (!match) throw new Error(`Unexpected argument "${rest[i]}".`);
    options[match[1]] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[(i += 1)] : 'true';
  }
  return options;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();

/** HTTP to the QA Agent with bounded retries for transient failures (network, 5xx, 429). */
async function api(base, pathname, { method = 'GET', body, raw = false, attempts = 4, timeoutMs = 30_000 } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(`${base}${pathname}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 500 || response.status === 429) {
        last = new Error(`${method} ${pathname}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
      } else if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        const error = new Error(`${method} ${pathname}: HTTP ${response.status} ${detail.error?.message || ''} ${(detail.error?.details || []).map((d) => d.message).join(' ')}`.trim());
        error.permanent = true;
        throw error;
      } else {
        return raw ? Buffer.from(await response.arrayBuffer()) : response.json();
      }
    } catch (error) {
      if (error.permanent) throw error;
      last = error.name === 'TimeoutError' ? new Error(`${method} ${pathname}: no answer within ${timeoutMs / 1000} s`) : error;
    }
    if (attempt < attempts) {
      const wait = Math.min(15_000, 2000 * 2 ** (attempt - 1));
      say(`${last.message} — retrying in ${wait / 1000} s (attempt ${attempt + 1} of ${attempts}).`);
      await sleep(wait);
    }
  }
  const error = new Error(`The QA Agent could not be reached after ${attempts} attempts: ${last.message}`);
  error.unreachable = true;
  throw error;
}

async function waitForBackend(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
      const health = await response.json().catch(() => ({}));
      if (response.ok && health.database?.status === 'connected') return health;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) throw new Error(`The BugSnap backend at ${base} did not become healthy within ${Math.round(timeoutMs / 1000)} s.`);
    await sleep(2000);
  }
}

function eventRequest(options) {
  if (process.env.GITHUB_ACTIONS === 'true' || process.env.GITHUB_EVENT_NAME) {
    const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {};
    return { ...pipelineRequestFromGithub({ eventName: process.env.GITHUB_EVENT_NAME, event, env: process.env, mainBranches: options.mainBranches, developBranches: options.developBranches }), event };
  }
  // Local: explicit revisions.
  const head = git('rev-parse', '--verify', `${options.head || 'HEAD'}^{commit}`);
  const base = options.base ? git('rev-parse', '--verify', `${options.base}^{commit}`) : null;
  const mode = options.mode || 'impacted';
  let branch = null;
  try {
    branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  } catch {
    /* detached */
  }
  return {
    event: {},
    request: {
      eventName: 'local', trigger: 'local', mode, branch, targetBranch: null, headSha: head, baseSha: base,
      compare: base ? 'merge_base' : 'default_branch', defaultBranch: options['default-branch'] || 'main', pullRequest: null,
      commit: { message: git('log', '-1', '--format=%B', head).slice(0, 4000), author: git('log', '-1', '--format=%an', head).slice(0, 100) },
      forced: false, ci: { provider: 'github', repository: null, workflowRunId: null, runAttempt: 1, runNumber: null, runUrl: null, actor: 'local' },
    },
  };
}

/** Gates from the pull request's target commit; otherwise the checked-out file is read by the backend. */
function gatesFor(request, file) {
  if (!request.pullRequest || !SHA.test(request.baseSha || '')) return {};
  try {
    const raw = JSON.parse(git('show', `${request.baseSha}:${file}`));
    return { gates: raw, gatesSource: `${file} @ ${request.baseSha.slice(0, 7)} (target branch)` };
  } catch {
    return { gates: {}, gatesSource: `defaults (${file} not on the target branch)` };
  }
}

function githubClient() {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) return null;
  return createGithubClient({ token, repository, apiUrl: process.env.GITHUB_API_URL || 'https://api.github.com' });
}

/** Results of the latest finished QA pipeline on the comparison branch (from its artifact). */
async function previousResults(github, branch) {
  if (!github || !branch) return null;
  try {
    const workflow = (process.env.GITHUB_WORKFLOW_REF || '').split('@')[0].split('/').pop() || 'qa-agent.yml';
    const runs = (await github.listWorkflowRuns(workflow, `&status=completed&branch=${encodeURIComponent(branch)}`)).workflow_runs || [];
    for (const run of runs.filter((r) => String(r.id) !== process.env.GITHUB_RUN_ID).slice(0, 5)) {
      const artifact = ((await github.listRunArtifacts(run.id)).artifacts || []).find((a) => a.name === 'qa-agent-results' && !a.expired);
      if (!artifact) continue;
      const files = await github.downloadArtifact(artifact.id, { maxBytes: 100 * 1024 * 1024 });
      const bundle = JSON.parse(files.get('bundle.json')?.toString('utf8') || 'null');
      if (!bundle?.runs) continue;
      return {
        label: `${bundle.pipeline.pipelineKey} (workflow run ${run.id}, ${branch} @ ${String(bundle.pipeline.headSha).slice(0, 7)})`,
        executionCoverage: bundle.pipeline.summary?.executionCoverage ?? null,
        results: bundle.runs.flatMap((r) => r.results.map((x) => ({ caseKey: x.caseKey, status: x.status }))),
      };
    }
  } catch (error) {
    say(`Previous results unavailable: ${error.message}`);
  }
  return null;
}

const ICON = { PASSED: '✅', FAILED: '❌', BLOCKED: '⛔' };

function markdownSummary(pipeline, report, extra = {}) {
  const s = report?.sections;
  const gate = pipeline.gateStatus || 'BLOCKED';
  const lines = [
    `## ${ICON[gate] || ''} BugSnap QA Agent: quality gate **${gate}**`,
    '',
    `| Project | Branch | Commit | Pipeline | Execution ID |`,
    `|---|---|---|---|---|`,
    `| BugSnap AI | \`${pipeline.branch || 'detached'}\`${pipeline.targetBranch ? ` → \`${pipeline.targetBranch}\`` : ''} | \`${pipeline.headSha.slice(0, 7)}\` | ${pipeline.ci?.runUrl ? `[#${pipeline.ci.workflowRunId}](${pipeline.ci.runUrl})` : 'local'} | ${pipeline.pipelineKey} |`,
    '',
  ];
  if (s) {
    const e = s.execution;
    const pct = (v) => (v === null || v === undefined ? 'N/A' : `${v}%`);
    lines.push(
      `**Change:** ${s.changeImpact.classification.primaryLabel} (${s.changeImpact.classification.confidence} confidence), ${s.changeImpact.changedFiles.total} file(s). ` +
        `**Features tested:** ${s.changeImpact.modifiedFeatures.map((f) => f.featureKey).join(', ') || 'none mapped'}` +
        `${s.changeImpact.uncertainFeatures.length ? ` (uncertain: ${s.changeImpact.uncertainFeatures.map((f) => f.featureKey).join(', ')})` : ''}.`,
      '',
      '| Total | Passed | Failed | Skipped | Blocked | Not run | Pass % | Coverage |',
      '|---|---|---|---|---|---|---|---|',
      `| ${e.total} | ${e.passed} | ${e.failed} | ${e.skipped} | ${e.blocked} | ${e.notRun} | ${pct(e.passPercentage)} | ${pct(e.executionCoverage)} |`,
      ''
    );
    if (s.gate.reasons?.length) lines.push('**Gate reasons:**', ...s.gate.reasons.map((r) => `- ${r}`), '');
    const failed = s.results.filter((r) => r.status === 'FAILED').slice(0, 10);
    if (failed.length) lines.push('**Failed tests:**', ...failed.map((r) => `- \`${r.caseKey}\` ${r.title}: ${r.actual.slice(0, 200)}`), '');
    if (s.testCases.autonomous?.enabled) {
      const defects = (pipeline.defects || []).filter((d) => d.autoCreate).length;
      lines.push(`🤖 _Fully automatic mode: ${s.testCases.agentApproved} AI-generated test case(s) approved by the agent, ${s.testCases.agentApprovedRun} run (not reviewed by a person)${defects ? `; ${defects} bug(s) to be created when the dashboard imports this pipeline` : ''}._`, '');
    }
    if (s.testCases.pendingApproval) lines.push(`_${s.testCases.pendingApproval} test case(s) wait for approval in the BugSnap dashboard; they did not run._`, '');
    lines.push(`**Release readiness:** ${s.assessment.recommendation}`, '');
  } else if (pipeline.errorMessage) {
    lines.push(`**The pipeline did not complete:** ${pipeline.errorMessage}`, '', '_No test results were recorded._', '');
  }
  if (extra.artifact) lines.push(`Full report (HTML, PDF, Excel, JSON, JUnit), screenshots and traces: artifact **${extra.artifact}** of this workflow run.`);
  return lines.join('\n');
}

async function writeStepSummary(markdown) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

async function download(base, outDir, pipeline) {
  const written = [];
  const save = async (name, data) => {
    await fs.mkdir(path.dirname(path.join(outDir, name)), { recursive: true });
    await fs.writeFile(path.join(outDir, name), data);
    written.push(name);
  };
  for (const [format, name] of [['html', 'report.html'], ['pdf', 'report.pdf'], ['xlsx', 'report.xlsx'], ['json', 'report.json'], ['junit', 'junit.xml']]) {
    try {
      await save(name, await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}/report.${format}`, { raw: true, timeoutMs: 120_000 }));
    } catch (error) {
      say(`Report ${name} could not be generated: ${error.message}`);
    }
  }
  const bundle = await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}/bundle`);
  for (const artifact of bundle.artifacts) {
    try {
      await save(artifact.file, await api(base, `/api/qa-agent/runs/${artifact.runId}/results/${artifact.resultId}/artifacts/${artifact.index}`, { raw: true }));
    } catch (error) {
      say(`Evidence ${artifact.file} could not be downloaded: ${error.message}`);
    }
  }
  await save('bundle.json', JSON.stringify(bundle, null, 2));
  const drafts = (bundle.pipeline.selection?.generated?.testCases || []).filter((c) => c.status !== 'approved');
  if (drafts.length) await save('pending-test-cases.json', JSON.stringify({ note: 'AI-generated DRAFT test cases: review and approve them in the BugSnap dashboard. They were not executed.', featureKey: bundle.pipeline.selection.generated.featureKey, testCases: drafts }, null, 2));
  return written;
}

async function run(options) {
  const base = (options.api || process.env.BUGSNAP_QA_URL || 'http://localhost:5000').replace(/\/+$/, '');
  const outDir = path.resolve(options.out || 'qa-agent-results');
  await fs.mkdir(outDir, { recursive: true });
  const { request, skip, event } = eventRequest(options);
  if (skip) {
    say(`Nothing to do: ${skip}`);
    await writeStepSummary(`BugSnap QA Agent: skipped. ${skip}`);
    return 0;
  }
  const github = githubClient();

  // A push to a branch with an open pull request is tested by the pull_request event for the same commit.
  if (request.trigger === 'push' && github && request.branch) {
    try {
      const owner = (process.env.GITHUB_REPOSITORY || '').split('/')[0];
      const pulls = await github.openPullsForBranch(owner, request.branch);
      if (pulls.some((p) => p.head?.sha === request.headSha)) {
        const message = `Skipped: pull request #${pulls[0].number} covers ${request.headSha.slice(0, 7)}; its pull_request run tests this commit.`;
        say(message);
        await writeStepSummary(`BugSnap QA Agent: ${message}`);
        return 0;
      }
    } catch (error) {
      say(`Could not check for an open pull request (${error.message}); testing the push.`);
    }
  }

  const gatesFile = options['gates-file'] || 'qa/quality-gates.json';
  const gateInfo = gatesFor(request, gatesFile);
  if (gateInfo.gates) {
    const { errors } = parseGateConfig(gateInfo.gates);
    if (errors.length) say(`Quality gate configuration problems: ${errors.join(' ')}`);
  }
  const previous = await previousResults(github, request.targetBranch || request.branch);
  const body = {
    ...request,
    repository: request.ci.repository,
    ...gateInfo,
    previous,
    buildVersion: process.env.GITHUB_RUN_NUMBER ? `${request.headSha.slice(0, 7)}+ci.${process.env.GITHUB_RUN_NUMBER}` : request.headSha.slice(0, 7),
    ai: options.ai !== 'false',
    ...(options['idempotency-key'] ? { idempotencyKey: options['idempotency-key'] } : {}),
  };

  let pipeline;
  try {
    pipeline = await api(base, '/api/qa-agent/ci/pipelines', { method: 'POST', body });
  } catch (error) {
    const message = error.message;
    say(`BLOCKED: ${message}`);
    await fs.writeFile(path.join(outDir, 'pipeline-error.json'), JSON.stringify({ status: 'BLOCKED', stage: 'Trigger AI QA Agent', error: message, at: new Date().toISOString(), note: 'No test results were recorded.' }, null, 2));
    await writeStepSummary(`## ⛔ BugSnap QA Agent: quality gate **BLOCKED**\n\nThe QA Agent could not be triggered: ${message}\n\n_No test results were recorded._`);
    return 1;
  }
  say(`${pipeline.pipelineKey} ${pipeline.duplicate ? 'already received (same event): following it' : 'started'} — execution ID ${pipeline.pipelineKey} (${pipeline.id}).`);

  // Follow the stages.
  const deadline = Date.now() + Number(options.timeout || 60 * 60_000);
  const printed = new Set();
  for (;;) {
    pipeline = await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}`);
    for (const stage of pipeline.stages || []) {
      const key = `${stage.id}:${stage.status}`;
      if (stage.status !== 'pending' && !printed.has(key)) {
        printed.add(key);
        say(`[${stage.status.toUpperCase()}] ${stage.name}${stage.message ? `: ${stage.message}` : ''}`);
      }
    }
    if (['completed', 'failed', 'cancelled'].includes(pipeline.status)) break;
    if (Date.now() > deadline) {
      await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}/cancel`, { method: 'POST' }).catch(() => {});
      say('The pipeline did not finish in time; it was cancelled.');
      pipeline = await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}`);
      break;
    }
    await sleep(3000);
  }

  let files = [];
  let report = null;
  try {
    files = await download(base, outDir, pipeline);
    report = JSON.parse(await fs.readFile(path.join(outDir, 'report.json'), 'utf8'));
  } catch (error) {
    say(`Reports could not be downloaded: ${error.message}`);
  }
  const markdown = markdownSummary(pipeline, report, { artifact: process.env.GITHUB_ACTIONS ? 'qa-agent-results' : null });
  await fs.writeFile(path.join(outDir, 'summary.md'), markdown);
  await writeStepSummary(markdown);

  const notifications = ['job summary'];
  let commentUrl = null;
  if (request.pullRequest?.number && github && process.env.QA_CI_COMMENT !== 'false') {
    try {
      const { comment, updated } = await github.upsertPullRequestComment(request.pullRequest.number, markdown);
      commentUrl = comment?.html_url || null;
      notifications.push(`pull request #${request.pullRequest.number} comment ${updated ? 'updated' : 'created'}`);
      say(`Pull request #${request.pullRequest.number} comment ${updated ? 'updated' : 'created'}.`);
    } catch (error) {
      // Pull requests from forks get a read-only token: report it, don't fail the tests' result.
      notifications.push(`pull request comment not posted: ${error.message.slice(0, 150)}`);
      say(`Could not comment on the pull request: ${error.message}`);
    }
  }
  await api(base, `/api/qa-agent/ci/pipelines/${pipeline.id}/publication`, {
    method: 'POST',
    body: { artifacts: files, artifactName: 'qa-agent-results', commentUrl, notifications, ok: files.includes('report.html') },
  }).catch((error) => say(`Could not record the publication: ${error.message}`));

  const gate = pipeline.gateStatus || 'BLOCKED';
  const enforced = pipeline.gate?.enforced !== false;
  say(`Quality gate ${gate}${enforced ? '' : ' (not enforced)'}${pipeline.gate?.reasons?.length ? `: ${pipeline.gate.reasons.join('; ')}` : ''}.`);
  say(`Reports written to ${outDir}: ${files.length} file(s).`);
  return enforced && gate !== 'PASSED' ? 1 : 0;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const base = (options.api || process.env.BUGSNAP_QA_URL || 'http://localhost:5000').replace(/\/+$/, '');
  if (options.command === 'wait') {
    const health = await waitForBackend(base, Number(options.timeout || 180_000));
    say(`Backend ready (database ${health.database.status}).`);
    return 0;
  }
  if (options.command === 'import-catalog') {
    const file = options.file || 'qa/catalog.json';
    let catalog;
    try {
      catalog = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') {
        say(`${file} does not exist: no approved tests to run yet. Export it from the dashboard (AI QA Agent → CI/CD Automation → Settings).`);
        return 0;
      }
      throw new Error(`${file} is not valid JSON: ${error.message}`);
    }
    const result = await api(base, '/api/qa-agent/ci/catalog/import', { method: 'POST', body: catalog, timeoutMs: 120_000 });
    say(`Catalog imported: ${result.features} feature(s), ${result.testCases} approved test case(s), ${result.automated} automated.`);
    for (const warning of result.warnings || []) say(`Warning: ${warning}`);
    return 0;
  }
  if (options.command === 'run') return run(options);
  throw new Error(`Unknown command "${options.command}". Use wait, import-catalog or run.`);
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`[BugSnap QA CI] ${error.message}`);
    process.exit(2);
  });
