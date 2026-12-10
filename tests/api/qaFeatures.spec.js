// AI QA Agent, phase 1: features API (/api/qa-agent/*) against the real backend, database and
// this repository's git history (commit f2a94e2 changed 8 files; c69edc2 is its parent).
import { test, expect } from '@playwright/test';

const FIX_COMMIT = 'f2a94e2';
const PARENT_COMMIT = 'c69edc2';
const FEATURE_KEY = /^FEAT-\d{3,}$/;

const fieldsOf = async (response) => (await response.json()).error.details.map((detail) => detail.field);

test.describe('QA Agent features API', () => {
  test('QF-A01: a feature entered by hand is saved with its ID, risk and missing requirements', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features', {
      data: { name: 'Login with OTP', requirements: 'Users log in with a 6-digit one-time password.' },
    });
    expect(response.status()).toBe(201);
    const feature = await response.json();
    expect(response.headers()['location']).toBe(`/api/qa-agent/features/${feature.id}`);
    expect(feature.featureKey).toMatch(FEATURE_KEY);
    expect(feature).toMatchObject({
      name: 'Login with OTP',
      source: 'manual',
      changedFiles: [],
      relatedApis: [],
      risk: { level: 'medium', estimate: null, setBy: 'estimate', reasons: ['No changed files to estimate from: set the risk level yourself.'] },
    });
    expect(feature.missingRequirements).toEqual([
      'Describe what the feature should do (the expected behaviour).',
      'Add acceptance criteria: test cases cannot be traced to requirements without them.',
      'Say what is in and out of the testing scope.',
    ]);

    const read = await request.get(`/api/qa-agent/features/${feature.id}`);
    expect(await read.json()).toEqual(feature);
  });

  test('QF-A02: features from listed files get their impact from the real source code', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features', {
      data: {
        name: 'Capture validation',
        detection: { source: 'changed_files', files: ['backend/validators/captureValidator.js'] },
      },
    });
    expect(response.status()).toBe(201);
    const feature = await response.json();
    expect(feature.source).toBe('changed_files');
    expect(feature.changedFiles).toEqual([
      { path: 'backend/validators/captureValidator.js', status: 'listed', additions: null, deletions: null },
    ]);
    expect(feature.impactedModules[0]).toEqual({ name: 'Backend · validators/captureValidator', kind: 'changed' });
    expect(feature.impactedModules).toContainEqual({ name: 'Backend · services/captureService', kind: 'dependent' });
    expect(feature.relatedApis).toEqual(expect.arrayContaining(['POST /api/captures', 'PUT /api/captures/:id']));
    expect(feature.relatedTests).toContain('tests/api/captures.spec.js');
    expect(feature.risk).toMatchObject({ level: 'medium', estimate: 'medium', setBy: 'estimate' });
    expect(feature.risk.reasons).toContain('Changes input validation rules.');
    expect(feature.missingRequirements).toContain(
      'Detected from code changes only: changed code does not say what the business behaviour should be. Confirm it.'
    );
  });

  test('QF-A03: detecting a commit previews its changes and saves nothing', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features/detect', { data: { source: 'git_commit', commit: FIX_COMMIT } });
    expect(response.status()).toBe(200);
    const preview = await response.json();
    expect(preview.id).toBeUndefined();
    expect(preview.gitRef).toMatchObject({ shortSha: FIX_COMMIT });
    expect(preview.changedFiles).toHaveLength(8);
    expect(preview.changedFiles).toContainEqual({ path: 'backend/utils/json.js', status: 'added', additions: 10, deletions: 0 });
    expect(preview.commits[0].subject).toBe('fix(api): make capture status read-only and strip NUL characters');
    expect(preview.suggestedName).toBe('fix(api): make capture status read-only and strip NUL characters');
    expect(preview.relatedApis).toContain('PUT /api/captures/:id');
    expect(preview.relatedTests).toEqual(expect.arrayContaining(['tests/api/captures.spec.js', 'tests/e2e/dashboard.spec.js']));

    // Other tests add features in parallel, so check that none was saved from this commit.
    const features = (await (await request.get('/api/qa-agent/features')).json()).features;
    expect(features.filter((f) => f.source === 'git_commit' || f.name === preview.suggestedName)).toEqual([]);
  });

  test('QF-A04: a branch comparison finds what the compare branch changed since the base', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features/detect', {
      data: { source: 'git_branch', base: PARENT_COMMIT, head: FIX_COMMIT },
    });
    expect(response.status()).toBe(200);
    const preview = await response.json();
    expect(preview.changedFiles.map((file) => file.path)).toContain('backend/validators/captureValidator.js');
    expect(preview.changedFiles).toHaveLength(8);
    expect(preview.commits.map((commit) => commit.shortSha)).toEqual([FIX_COMMIT]);
  });

  test('QF-A05: detected facts sent by the client are ignored', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features', {
      data: {
        name: 'Tampered',
        changedFiles: [{ path: 'evil.js' }],
        relatedApis: ['DELETE /api/everything'],
        source: 'git_commit',
        missingRequirements: [],
        risk: { level: 'low' },
        featureKey: 'FEAT-999',
      },
    });
    expect(response.status()).toBe(201);
    const feature = await response.json();
    expect(feature).toMatchObject({ source: 'manual', changedFiles: [], relatedApis: [] });
    expect(feature.featureKey).not.toBe('FEAT-999');
    expect(feature.missingRequirements.length).toBeGreaterThan(0);
  });

  test('QF-A06: invalid input is rejected with every field listed', async ({ request }) => {
    const response = await request.post('/api/qa-agent/features', {
      data: { name: '   ', riskLevel: 'extreme', acceptanceCriteria: 'not a list', description: 7 },
    });
    expect(response.status()).toBe(400);
    expect((await fieldsOf(response)).sort()).toEqual(['acceptanceCriteria', 'description', 'name', 'riskLevel']);

    const tooMany = await request.post('/api/qa-agent/features', {
      data: { name: 'x', acceptanceCriteria: Array.from({ length: 51 }, (_, i) => `AC ${i}`) },
    });
    expect(await fieldsOf(tooMany)).toEqual(['acceptanceCriteria']);

    const badSource = await request.post('/api/qa-agent/features/detect', { data: { source: 'shell' } });
    expect(await fieldsOf(badSource)).toEqual(['detection.source']);
  });

  test('QF-A07: git options, path traversal and ignored files are refused', async ({ request }) => {
    for (const commit of ['--output=/tmp/x', 'HEAD;rm -rf /', 'main..evil', '$(whoami)']) {
      const response = await request.post('/api/qa-agent/features/detect', { data: { source: 'git_commit', commit } });
      expect(response.status(), commit).toBe(400);
    }
    const unknown = await request.post('/api/qa-agent/features/detect', { data: { source: 'git_commit', commit: 'no-such-branch' } });
    expect((await unknown.json()).error.details[0].message).toBe('"no-such-branch" is not a branch or commit in this repository.');

    for (const file of ['../outside.txt', '/etc/passwd', 'C:/Windows/win.ini', 'backend/../../x']) {
      const response = await request.post('/api/qa-agent/features/detect', { data: { source: 'changed_files', files: [file] } });
      expect(response.status(), file).toBe(400);
      expect((await response.json()).error.details[0].message).toContain('is not a path inside the repository');
    }
    // backend/.env exists on disk but git ignores it, so it is not a repository file.
    const secret = await request.post('/api/qa-agent/features/detect', { data: { source: 'changed_files', files: ['backend/.env'] } });
    expect(secret.status()).toBe(400);
    expect((await secret.json()).error.details[0].message).toBe('"backend/.env" is not a file in the repository.');
  });

  test('QF-A08: editing requirements numbers the criteria, clears flags and records who set the risk', async ({ request }) => {
    const created = await (
      await request.post('/api/qa-agent/features', {
        data: { name: 'Capture edits', detection: { source: 'changed_files', files: ['backend/validators/captureValidator.js'] } },
      })
    ).json();

    const response = await request.put(`/api/qa-agent/features/${created.id}`, {
      data: {
        description: 'Only bug description fields can be edited.',
        requirements: 'PUT /api/captures/:id rejects a status change with HTTP 400.',
        acceptanceCriteria: ['Sending status returns 400', '   ', 'Title edits still work'],
        testingScope: 'Capture update API.',
        riskLevel: 'high',
      },
    });
    expect(response.status()).toBe(200);
    const updated = await response.json();
    expect(updated.acceptanceCriteria).toEqual([
      { id: 'AC-1', text: 'Sending status returns 400' },
      { id: 'AC-2', text: 'Title edits still work' },
    ]);
    expect(updated.missingRequirements).toEqual([]);
    expect(updated.risk).toMatchObject({ level: 'high', estimate: 'medium', setBy: 'person' });
    expect(updated.changedFiles).toEqual(created.changedFiles);

    const reverted = await (await request.put(`/api/qa-agent/features/${created.id}`, { data: { riskLevel: null } })).json();
    expect(reverted.risk).toMatchObject({ level: 'medium', estimate: 'medium', setBy: 'estimate' });

    const empty = await request.put(`/api/qa-agent/features/${created.id}`, { data: { changedFiles: [] } });
    expect(empty.status()).toBe(400);
    expect(await fieldsOf(empty)).toEqual(['body']);
  });

  test('QF-A09: detecting again uses the stored input and keeps a risk set by a person', async ({ request }) => {
    const fromFiles = await (
      await request.post('/api/qa-agent/features', {
        data: { name: 'Redetect', riskLevel: 'critical', detection: { source: 'changed_files', files: ['backend/app.js'] } },
      })
    ).json();
    expect(fromFiles.risk).toMatchObject({ level: 'critical', setBy: 'person' });

    const again = await request.post(`/api/qa-agent/features/${fromFiles.id}/redetect`);
    expect(again.status()).toBe(200);
    const redetected = await again.json();
    expect(redetected.changedFiles.map((file) => file.path)).toEqual(['backend/app.js']);
    expect(redetected.risk).toMatchObject({ level: 'critical', setBy: 'person' });

    const manual = await (await request.post('/api/qa-agent/features', { data: { name: 'Manual' } })).json();
    const refused = await request.post(`/api/qa-agent/features/${manual.id}/redetect`);
    expect(refused.status()).toBe(409);
    expect((await refused.json()).error.code).toBe('NOTHING_TO_DETECT');
  });

  test('QF-A10: deleting removes the feature; bad and unknown IDs are handled', async ({ request }) => {
    const created = await (await request.post('/api/qa-agent/features', { data: { name: 'To delete' } })).json();
    expect((await request.delete(`/api/qa-agent/features/${created.id}`)).status()).toBe(204);
    expect((await request.get(`/api/qa-agent/features/${created.id}`)).status()).toBe(404);
    expect((await request.delete(`/api/qa-agent/features/${created.id}`)).status()).toBe(404);
    expect((await request.get('/api/qa-agent/features/not-a-uuid')).status()).toBe(400);
  });

  test('QF-A11: the overview has real counts and the repository status', async ({ request }) => {
    await request.post('/api/qa-agent/features', { data: { name: 'Overview check', riskLevel: 'high' } });
    const response = await request.get('/api/qa-agent/overview');
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    const overview = await response.json();
    expect(overview.features.total).toBeGreaterThanOrEqual(1);
    expect(overview.features.highRisk).toBeGreaterThanOrEqual(1);
    expect(overview.features.total).toBe(overview.features.manual + overview.features.fromGit);
    expect(overview.recentFeatures.length).toBeLessThanOrEqual(5);
    expect(overview.repository).toMatchObject({ available: true, repository: expect.any(String) });

    const repo = await (await request.get('/api/qa-agent/repository')).json();
    expect(repo.branches.length).toBeGreaterThan(0);
    expect(repo.recentCommits[0]).toMatchObject({ sha: expect.stringMatching(/^[0-9a-f]{40}$/), subject: expect.any(String) });
  });
});
