// AI QA Agent commit trigger, without git or a database: which features a commit is related to,
// which of their test cases may run unattended, and how the post-commit hook block is installed
// next to other tools' hook commands. The full path (backend, QA instance, real run) is QA-A14.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { findRelatedFeatures, selectRunnableCases } from '../../backend/qa-agent/commitTrigger/relatedCases.js';
import { BEGIN, END, addBlock, hookBlock, removeBlock } from '../../scripts/install-qa-commit-hook.js';
import { MAX_CRITERIA, parseCommitMessage } from '../../backend/qa-agent/commitTrigger/commitMessage.js';
import { validateInference } from '../../backend/qa-agent/requirementInference/schema.js';
import { splitPatch } from '../../backend/qa-agent/git/gitClient.js';
import { buildExecutionReport } from '../../backend/qa-agent/reports/executionReport.js';
import { formatWait, isAiRateLimit, planAiQuotaWait } from '../../backend/qa-agent/agent/aiQuotaWait.js';

const feature = (id, { files = [], modules = [], apis = [], pages = [] } = {}) => ({
  id,
  changedFiles: files.map((path) => ({ path, status: 'M' })),
  impactedModules: modules.map(([name, kind = 'changed']) => ({ name, kind })),
  relatedApis: apis,
  uiPages: pages.map((path) => ({ path, component: 'X' })),
});

test.describe('Commit trigger: related features', () => {
  const commit = feature('commit', {
    files: ['backend/services/recordingService.js', 'frontend/src/pages/BugDetailsPage.jsx', 'backend/db/migrations/012_x.sql'],
    modules: [['Backend · recordings'], ['Frontend · bug details'], ['Database · migrations'], ['Backend · captures', 'dependent']],
    apis: ['GET /api/captures/:id'],
    pages: ['/bugs/:id'],
  });

  test('CT-01: a shared file, module, API or page relates a feature, with the reason', () => {
    const features = [
      feature('file', { files: ['backend/services/recordingService.js'], modules: [['Backend · recordings']] }),
      feature('module', { files: ['backend/controllers/recordingController.js'], modules: [['Backend · recordings']] }),
      feature('api', { apis: ['GET /api/captures/:id', 'POST /api/captures'] }),
      feature('page', { pages: ['/bugs/:id'] }),
    ];
    const related = findRelatedFeatures(commit, features);
    const reasons = Object.fromEntries(related.map((r) => [r.feature.id, r.reasons]));
    // A shared file already implies its module: the module is not listed again.
    expect(reasons.file).toEqual(['same changed file: backend/services/recordingService.js']);
    expect(reasons.module).toEqual(['same changed module: Backend · recordings']);
    expect(reasons.api).toEqual(['same API: GET /api/captures/:id']);
    expect(reasons.page).toEqual(['same page: /bugs/:id']);
  });

  test('CT-02: weak signals do not relate features; the commit itself is skipped', () => {
    const features = [
      commit, // the commit's own feature
      feature('migrations', { modules: [['Database · migrations']] }), // catch-all module
      feature('dependent', { modules: [['Backend · captures']] }), // the commit only depends on it
      feature('unrelated', { files: ['README.md'], modules: [['Docs']] }),
      feature('empty'),
    ];
    expect(findRelatedFeatures(commit, features)).toEqual([]);
  });
});

test.describe('Commit trigger: test cases that may run unattended', () => {
  const tc = (caseKey, status, state) => ({ id: caseKey.toLowerCase(), caseKey, status, state });
  const readinessOf = (testCase) => testCase.state;
  const ready = { runnable: true, blocker: '', needsApproval: false };

  test('CT-03: only approved, runnable cases that change no data are selected', () => {
    const cases = [
      tc('TC-1', 'approved', ready),
      tc('TC-2', 'draft', ready),
      tc('TC-3', 'approved', { runnable: false, blocker: 'Generate its automation first.', needsApproval: false }),
      tc('TC-4', 'approved', { runnable: true, blocker: '', needsApproval: true }),
    ];
    expect(selectRunnableCases(cases, readinessOf, 50)).toEqual({
      selected: [{ id: 'tc-1', caseKey: 'TC-1' }],
      leftOut: [
        { id: 'tc-3', caseKey: 'TC-3', reason: 'Generate its automation first.' },
        { id: 'tc-4', caseKey: 'TC-4', reason: 'Changes data: runs only when a person approves it for a run.' },
      ],
    });
  });

  test('CT-04: at most maxCases run; the rest are listed', () => {
    const cases = ['TC-1', 'TC-2', 'TC-3'].map((key) => tc(key, 'approved', ready));
    const { selected, leftOut } = selectRunnableCases(cases, readinessOf, 2);
    expect(selected.map((c) => c.caseKey)).toEqual(['TC-1', 'TC-2']);
    expect(leftOut).toEqual([{ id: 'tc-3', caseKey: 'TC-3', reason: 'More than 2 related test cases: not in this run.' }]);
  });
});

test.describe('Commit trigger: post-commit hook block', () => {
  const block = hookBlock('C:\\BugsnapAI');
  const otherHook = [
    '#!/bin/sh',
    '# another tool',
    'node "C:/Tools/other/cli.js" sync --sha "$(git rev-parse HEAD)" >/dev/null 2>&1 || true',
    'exit 0',
    '',
  ].join('\n');

  test('CT-05: the block runs the trigger script with a forward-slash path and never fails the commit', () => {
    expect(block.split('\n')[0]).toBe(BEGIN);
    expect(block.split('\n').at(-1)).toBe(END);
    expect(block).toContain('node "C:/BugsnapAI/scripts/qa-commit-trigger.js" || true');
  });

  test('CT-06: added before the final exit, keeping other commands; idempotent; removed cleanly', () => {
    const installed = addBlock(otherHook, block);
    const lines = installed.split('\n');
    expect(lines.indexOf(BEGIN)).toBeGreaterThan(lines.findIndex((l) => l.startsWith('node "C:/Tools/other')));
    expect(lines.indexOf(BEGIN)).toBeLessThan(lines.indexOf('exit 0'));
    expect(installed).toContain('node "C:/Tools/other/cli.js"');
    expect(addBlock(installed, block)).toBe(installed);
    expect(removeBlock(installed)).toBe(otherHook);
    expect(removeBlock(otherHook)).toBe(otherHook);
  });

  test('CT-07: a missing hook is created; a hook without exit gets the block at the end; CRLF is kept', () => {
    expect(addBlock('', block)).toBe(`#!/bin/sh\n${block}\n`);
    const noExit = '#!/bin/sh\necho hi\n';
    expect(addBlock(noExit, block)).toBe(`#!/bin/sh\necho hi\n${block}\n`);
    const crlf = otherHook.replace(/\n/g, '\r\n');
    const installed = addBlock(crlf, block);
    expect(installed).not.toMatch(/[^\r]\n/);
    expect(removeBlock(installed)).toBe(crlf);
  });

  test('CT-08: an older copy of the block is replaced, not duplicated; a broken block is refused', () => {
    const old = addBlock(otherHook, [BEGIN, 'node "D:/old/scripts/qa-commit-trigger.js" || true', END].join('\n'));
    const updated = addBlock(old, block);
    expect(updated.split(BEGIN)).toHaveLength(2);
    expect(updated).not.toContain('D:/old');
    expect(() => removeBlock(`#!/bin/sh\n${BEGIN}\necho x\n`)).toThrow(/without/);
  });
});

test.describe('Commit trigger: acceptance criteria from the commit message', () => {
  test('CT-09: an "Acceptance:" list becomes the criteria; the rest of the body the description; trailers are dropped', () => {
    const body = [
      'Adds an export button to the Bugs page.',
      '',
      'Acceptance:',
      '- The Bugs page has an "Export CSV" button',
      '* The file has one row per bug',
      '  with its ID, title and status',
      '1. An empty list exports only the header row',
      '2) Export is refused while a filter is invalid',
      '',
      'Notes: the column order matches the table.',
      '',
      'Co-Authored-By: Someone <someone@example.com>',
      'Refs: #42',
    ].join('\n');
    expect(parseCommitMessage(body)).toEqual({
      description: 'Adds an export button to the Bugs page.\n\nNotes: the column order matches the table.',
      criteria: [
        'The Bugs page has an "Export CSV" button',
        'The file has one row per bug with its ID, title and status',
        'An empty list exports only the header row',
        'Export is refused while a filter is invalid',
      ],
      truncated: false,
    });
  });

  test('CT-10: header variants, an item on the header line, CRLF, checkboxes and duplicates', () => {
    expect(parseCommitMessage('Acceptance criteria:\r\n- [ ] Saves the draft\r\n- [x] Saves the draft\r\n').criteria).toEqual(['Saves the draft']);
    expect(parseCommitMessage('AC: Users can log out').criteria).toEqual(['Users can log out']);
    expect(parseCommitMessage('acceptance:\nUsers can log out').criteria).toEqual(['Users can log out']);
  });

  test('CT-11: no section means no criteria, and nothing is guessed from other lists', () => {
    const body = 'Refactor the exporter.\n\n- migration 013: new table\n- routes: two endpoints\n\nCo-Authored-By: X <x@example.com>';
    expect(parseCommitMessage(body)).toEqual({
      description: 'Refactor the exporter.\n\n- migration 013: new table\n- routes: two endpoints',
      criteria: [],
      truncated: false,
    });
    expect(parseCommitMessage('')).toEqual({ description: '', criteria: [], truncated: false });
    // A body made only of trailers has no description.
    expect(parseCommitMessage('Signed-off-by: A <a@example.com>').description).toBe('');
  });

  test('CT-12: the section ends at a blank line followed by text or at another heading; limits are applied', () => {
    const ended = parseCommitMessage('Acceptance:\n- One\n\nMore description.\n- not a criterion');
    expect(ended.criteria).toEqual(['One']);
    expect(ended.description).toBe('More description.\n- not a criterion');
    const heading = parseCommitMessage('Acceptance:\n- One\nOut of scope:\n- Two');
    expect(heading.criteria).toEqual(['One']);

    const many = parseCommitMessage(`Acceptance:\n${Array.from({ length: MAX_CRITERIA + 5 }, (_, i) => `- Item ${i + 1}`).join('\n')}`);
    expect(many.criteria).toHaveLength(MAX_CRITERIA);
    expect(many.truncated).toBe(true);
    const long = parseCommitMessage(`Acceptance:\n- ${'x'.repeat(1200)}`);
    expect(long.criteria[0]).toHaveLength(1000);
    expect(long.truncated).toBe(true);
  });
});

test.describe('Fully automatic mode: inferred requirements, patches and report labels', () => {
  const answer = (o = {}) =>
    JSON.stringify({
      summary: 'Adds a CSV export.',
      requirements: 'Users can export bugs.',
      acceptanceCriteria: ['The Bugs page has an Export button', 'The Bugs page has an Export button'],
      testingScope: 'Bugs page.',
      openQuestions: [],
      noBehaviourReason: '',
      confidence: 'medium',
      ...o,
    });

  test('CT-13: inferred requirements are checked strictly; duplicates are merged; no criteria needs a reason', () => {
    expect(validateInference(answer()).acceptanceCriteria).toEqual(['The Bugs page has an Export button']);
    expect(validateInference(answer({ acceptanceCriteria: [], noBehaviourReason: 'Only refactoring.' })).noBehaviourReason).toBe('Only refactoring.');
    expect(() => validateInference(answer({ acceptanceCriteria: [] }))).toThrow(/without a noBehaviourReason/);
    expect(() => validateInference(answer({ confidence: 'certain' }))).toThrow(/confidence/);
    expect(() => validateInference(answer({ acceptanceCriteria: Array.from({ length: 11 }, (_, i) => `C${i}`) }))).toThrow(/more than 10/);
    expect(() => validateInference(answer({ summary: '' }))).toThrow(/summary is empty/);
    expect(() => validateInference('{"summary": ')).toThrow(/not valid JSON/);
  });

  test('CT-14: the patch sent to the AI leaves out secrets, lock files and binaries, and is size-limited', () => {
    const diff = (file, body) => `diff --git a/${file} b/${file}\nindex 1..2 100644\n--- a/${file}\n+++ b/${file}\n${body}\n`;
    const output = [
      diff('src/a.js', '@@ -1 +1 @@\n-old\n+new'),
      diff('backend/.env', '@@ -1 +1 @@\n-KEY=1\n+KEY=2'),
      diff('certs/server.pem', '@@ -1 +1 @@\n+---'),
      diff('package-lock.json', '@@ -1 +1 @@\n+{}'),
      `diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n`,
      diff('src/big.js', `@@ -1 +1 @@\n+${'x'.repeat(500)}`),
      diff('src/late.js', '@@ -1 +1 @@\n+late'),
    ].join('');
    const result = splitPatch(output, { maxPerFile: 100, maxTotal: 125 });
    expect(result.files.map((f) => f.path)).toEqual(['src/a.js', 'src/big.js']);
    expect(result.files[0].patch).toBe('@@ -1 +1 @@\n-old\n+new');
    expect(result.files[1].patch.endsWith('… (cut)')).toBe(true);
    expect(result.files[1].truncated).toBe(true);
    expect(result.omitted).toEqual(['backend/.env', 'certs/server.pem', 'package-lock.json', 'logo.png', 'src/late.js']);
    expect(result.truncated).toBe(true);
  });

  test('CT-15: the report says what no person checked: inferred requirements, agent approvals, agent bugs', () => {
    const run = {
      id: 'run-1', runKey: 'RUN-001', status: 'failed', testCaseIds: ['c1', 'c2'], approvedDestructive: [],
      totals: { total: 2, passed: 1, failed: 1, skipped: 0, errors: 0 }, environment: {}, build: {},
      scope: { features: [{ id: 'f1', featureKey: 'FEAT-009', name: 'Commit abc', requirementsSource: 'ai_inferred', acceptanceCriteria: [{ id: 'AC-1', text: 'x' }],
        testCases: { total: 2, approved: 2, approvedByAgent: 2, manual: 0, automated: 2 } }] },
    };
    const result = (id, status) => ({ id: `r${id}`, testCaseId: `c${id}`, caseKey: `TC_${id}`, title: `Case ${id}`, status, artifacts: [], steps: [], errorMessage: status === 'failed' ? 'Error: x' : '', testCase: { requirementRefs: ['AC-1'] } });
    const defects = new Map([['r2', { captureId: 'cap-1', captureStatus: 'draft', linkedExisting: false, createdBy: 'agent' }]]);
    const report = buildExecutionReport({ run, results: [result(1, 'passed'), result(2, 'failed')], analyses: new Map(), defects, links: { api: 'http://a', app: 'http://b' } });
    expect(report.risks.join(' ')).toContain('The requirements of FEAT-009 were inferred by the AI from the code change and not verified by a person');
    expect(report.risks.join(' ')).toContain('2 test cases in scope were approved by the agent, not reviewed by a person.');
    expect(report.recommendations.join(' ')).toContain('Review the 1 bug the agent created automatically');
    expect(report.features[0].requirementsSource).toBe('ai_inferred');
    expect(report.defects.items[0].createdBy).toBe('agent');

    // A run a person approved says none of this.
    const reviewed = buildExecutionReport({
      run: { ...run, scope: { features: [{ ...run.scope.features[0], requirementsSource: 'person', testCases: { ...run.scope.features[0].testCases, approvedByAgent: 0 } }] } },
      results: [result(1, 'passed')], analyses: new Map(), defects: new Map(), links: { api: 'http://a', app: 'http://b' },
    });
    expect(reviewed.risks.join(' ')).not.toMatch(/inferred by the AI|approved by the agent/);
  });

  test('CT-16: a used-up AI quota makes a fully automatic run wait as long as the provider asks, within a limit', () => {
    const now = Date.parse('2026-12-11T05:00:00Z');
    const hour = 60 * 60_000;
    // Gemini's daily quota: "retry in 29960 s" → resume about 8 h 20 min later (plus a 5 s margin).
    const daily = planAiQuotaWait({ retryAfterSeconds: 29_960, now, since: null, maxWaitMs: 25 * hour });
    expect(daily).toMatchObject({ giveUp: false, since: '2026-12-11T05:00:00.000Z', delayMs: 29_965_000 });
    expect(daily.resumeAt).toBe(new Date(now + 29_965_000).toISOString());
    // No delay given: one minute.
    expect(planAiQuotaWait({ now, maxWaitMs: hour }).delayMs).toBe(65_000);
    // Waiting started earlier keeps its start; past the limit it gives up and says how long it waited.
    const since = new Date(now - 24 * hour).toISOString();
    expect(planAiQuotaWait({ retryAfterSeconds: 60, now, since, maxWaitMs: 25 * hour })).toMatchObject({ giveUp: false, since });
    expect(planAiQuotaWait({ retryAfterSeconds: 2 * 3600, now, since, maxWaitMs: 25 * hour })).toEqual({ giveUp: true, since, waitedMs: 24 * hour });
    // A start in the future or not a date counts as now.
    expect(planAiQuotaWait({ retryAfterSeconds: 1, now, since: 'garbage', maxWaitMs: hour }).since).toBe('2026-12-11T05:00:00.000Z');
    expect(isAiRateLimit({ code: 'AI_RATE_LIMITED' })).toBe(true);
    expect(isAiRateLimit({ code: 'AI_TIMEOUT' })).toBe(false);
    expect([formatWait(12_000), formatWait(4 * 60_000), formatWait(29_965_000), formatWait(2 * hour)]).toEqual(['12 s', '4 min', '8 h 19 min', '2 h']);
  });

  test('CT-17: the hook queues a commit the backend cannot take, and never fails the commit', () => {
    const script = fileURLToPath(new URL('../../scripts/qa-commit-trigger.js', import.meta.url));
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'bugsnap-hook-'));
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
    try {
      git('init', '-q');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first');
      const sha = git('rev-parse', 'HEAD');
      // Port 9 (discard): nothing listens, as when the backend is down.
      const run = () =>
        execFileSync(process.execPath, [script], { cwd: repo, encoding: 'utf8', env: { ...process.env, BUGSNAP_QA_URL: 'http://127.0.0.1:9' } });
      expect(run()).toContain(`${sha.slice(0, 7)} is queued and tested automatically when the backend starts`);
      run(); // a second attempt adds a second line; the backend skips commits it already has
      const lines = fs.readFileSync(path.join(repo, '.git', 'bugsnap-qa-pending.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ commit: sha, branch: expect.any(String), at: expect.any(String) });
      // Skipping on purpose queues nothing.
      fs.rmSync(path.join(repo, '.git', 'bugsnap-qa-pending.jsonl'));
      const skipped = execFileSync(process.execPath, [script], { cwd: repo, encoding: 'utf8', env: { ...process.env, BUGSNAP_SKIP_QA: '1' } });
      expect(skipped).toContain('Skipped');
      expect(fs.existsSync(path.join(repo, '.git', 'bugsnap-qa-pending.jsonl'))).toBe(false);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
