// AI QA Agent commit trigger, without git or a database: which features a commit is related to,
// which of their test cases may run unattended, and how the post-commit hook block is installed
// next to other tools' hook commands. The full path (backend, QA instance, real run) is QA-A14.
import { test, expect } from '@playwright/test';
import { findRelatedFeatures, selectRunnableCases } from '../../backend/qa-agent/commitTrigger/relatedCases.js';
import { BEGIN, END, addBlock, hookBlock, removeBlock } from '../../scripts/install-qa-commit-hook.js';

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
