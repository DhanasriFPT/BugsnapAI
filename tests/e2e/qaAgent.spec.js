// AI QA Agent, phase 1: Overview and New Features pages in the real dashboard (test frontend 5174 →
// test backend 5101 → bugsnap_ai_dashboard_test), with this repository's real git history.
import { test, expect } from '@playwright/test';
import { DASHBOARD_BACKEND_URL } from '../../playwright.config.js';

const api = (p) => `${DASHBOARD_BACKEND_URL}${p}`;
const nav = (page) => page.getByRole('navigation', { name: 'Main navigation' });

// The tests share one database and count features, so they run one after another.
test.describe.configure({ mode: 'serial' });

async function deleteAllFeatures(request) {
  // Approved test cases protect their feature: reopen them first (test database only).
  const { testCases } = await (await request.get(api('/api/qa-agent/test-cases?status=approved'))).json();
  for (const testCase of testCases) await request.post(api(`/api/qa-agent/test-cases/${testCase.id}/reopen`));
  const { features } = await (await request.get(api('/api/qa-agent/features'))).json();
  for (const feature of features) await request.delete(api(`/api/qa-agent/features/${feature.id}`));
}

test.beforeAll(async ({ request }) => {
  await deleteAllFeatures(request);
});

test.describe('AI QA Agent pages', () => {
  test('QE-01: the sidebar has an AI QA Agent section; the overview shows real numbers', async ({ page, request }) => {
    await page.goto('/qa-agent');
    await expect(page.getByRole('heading', { level: 1, name: 'AI QA Agent' })).toBeVisible();
    await expect(nav(page).getByText('AI QA Agent', { exact: true })).toBeVisible();
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Overview');

    // Empty database: zero, not made-up numbers, and an empty state.
    await expect(page.getByTestId('qa-stat-features')).toHaveText('0');
    await expect(page.getByText('No features yet')).toBeVisible();
    await expect(page.getByTestId('qa-repository')).toContainText('on branch');

    await request.post(api('/api/qa-agent/features'), { data: { name: 'Risky change', riskLevel: 'high' } });
    await request.post(api('/api/qa-agent/features'), {
      data: { name: 'Validator change', detection: { source: 'changed_files', files: ['backend/validators/captureValidator.js'] } },
    });
    await page.reload();
    await expect(page.getByTestId('qa-stat-features')).toHaveText('2');
    await expect(page.getByTestId('qa-stat-git')).toHaveText('1');
    await expect(page.getByTestId('qa-stat-high-risk')).toHaveText('1');
    await expect(page.getByTestId('qa-stat-needs-review')).toHaveText('2');
    await expect(page.getByTestId('feature-table').getByRole('row')).toHaveCount(3); // header + 2
  });

  // Runs while no test case is approved yet, so the commit cannot start a run here (that is QA-A14).
  test('QE-13: the overview lists what the agent did after each commit sent by the git hook', async ({ page, request }) => {
    await page.goto('/qa-agent');
    const panel = page.getByTestId('commit-triggers');
    await expect(panel.getByRole('heading', { name: /After each commit/ })).toBeVisible();
    await expect(panel.getByText('No commits received yet')).toBeVisible();
    await expect(panel).toContainText('npm run qa:hook:install');
    // This backend runs with QA_AGENT_AUTONOMOUS=false: the panel says so.
    await expect(panel.getByTestId('commit-trigger-mode')).toHaveText('With approvals');

    const sent = await request.post(api('/api/qa-agent/commit-trigger'), { data: { commit: '6db45bf', branch: 'feature/instant-replay' } });
    expect([200, 202]).toContain(sent.status());
    await page.reload();
    const row = panel.getByTestId('commit-trigger-row').first();
    await expect(row).toContainText('6db45bf');
    await expect(row).toContainText('feature/instant-replay');
    // The panel refreshes itself while the commit is processed.
    await expect(row.getByTestId('commit-trigger-status')).toHaveText('No related tests', { timeout: 30_000 });
    await expect(row).toContainText('0 features · 0 run');
    await expect(row.getByRole('link', { name: /attach the last 15\/30\/60 s/ })).toHaveAttribute('href', /\/qa-agent\/features\//);
    // The later tests count features: remove the one this commit added.
    const { triggers } = await (await request.get(api('/api/qa-agent/commit-triggers'))).json();
    for (const trigger of triggers) if (trigger.feature) await request.delete(api(`/api/qa-agent/features/${trigger.feature.id}`));
  });

  test('QE-02: a feature entered by hand is saved, shows what is missing, and can be completed', async ({ page }) => {
    await page.goto('/qa-agent/features');
    await page.getByRole('main').getByRole('link', { name: 'New Feature', exact: true }).click();
    await expect(page).toHaveURL(/\/qa-agent\/features\/new$/);
    await expect(nav(page).locator('.nav-item.active')).toHaveText('New Features');

    // The name is required.
    await page.getByRole('button', { name: 'Save feature' }).click();
    await expect(page.getByText('Feature name is required.')).toBeVisible();

    await page.getByLabel('Feature name').fill('Login with OTP');
    await page.getByLabel('Requirements / user stories').fill('As a user, I can log in with a 6-digit one-time password.');
    await page.getByRole('button', { name: 'Save feature' }).click();

    await expect(page).toHaveURL(/\/qa-agent\/features\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Login with OTP' })).toBeVisible();
    await expect(page.getByTestId('feature-key')).toHaveText(/^FEAT-\d{3,}$/);
    await expect(page.getByText('Entered by hand', { exact: true })).toBeVisible();
    const missing = page.getByTestId('missing-requirements');
    await expect(missing).toContainText('Needs review: 3 missing requirements');
    await expect(missing).toContainText('Add acceptance criteria');

    // Complete it: description, two criteria (one blank, dropped), scope and a risk level.
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Description').fill('Users sign in with a code sent to their phone.');
    await page.getByLabel('Acceptance criterion 1', { exact: true }).fill('A valid OTP logs the user in');
    await page.getByRole('button', { name: 'Add criterion' }).click();
    await page.getByRole('button', { name: 'Add criterion' }).click();
    await page.getByLabel('Acceptance criterion 3', { exact: true }).fill('An expired OTP is rejected');
    await page.getByLabel('Testing scope').fill('Login page and OTP verification.');
    await page.getByLabel('Risk level').selectOption('critical');
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect(page.getByTestId('requirements-complete')).toBeVisible();
    const requirements = page.getByTestId('feature-requirements');
    await expect(requirements).toContainText('AC-1 A valid OTP logs the user in');
    await expect(requirements).toContainText('AC-2 An expired OTP is rejected');
    await expect(page.getByTestId('risk-badge').first()).toHaveText('Critical');
    await expect(page.getByTestId('impact-details')).toContainText('Set by a person.');

    // Saved for real: still there after a reload.
    await page.reload();
    await expect(page.getByTestId('feature-requirements')).toContainText('AC-2 An expired OTP is rejected');
  });

  test('QE-03: listed files are checked first; the saved feature shows their real impact', async ({ page }) => {
    await page.goto('/qa-agent/features/new');
    await page.getByText('List of files', { exact: true }).click();
    await page.getByLabel('Feature name').fill('Capture validation');

    // Saving needs a detection preview first.
    await expect(page.getByRole('button', { name: 'Save feature' })).toBeDisabled();

    // A path outside the repository is refused by the backend.
    await page.getByLabel('Changed files').fill('../outside.txt');
    await page.getByRole('button', { name: 'Detect changes' }).click();
    await expect(page.getByText('"../outside.txt" is not a path inside the repository.')).toBeVisible();

    await page.getByLabel('Changed files').fill('backend/validators/captureValidator.js');
    await page.getByRole('button', { name: 'Detect changes' }).click();
    const preview = page.getByTestId('impact-details');
    await expect(preview.getByTestId('changed-files')).toContainText('backend/validators/captureValidator.js');
    await expect(preview.getByTestId('related-apis')).toContainText('PUT /api/captures/:id');
    await expect(preview.getByTestId('related-tests')).toContainText('tests/api/captures.spec.js');
    await expect(page.getByLabel('Risk level')).toContainText('Use the estimate (Medium)');

    await page.getByRole('button', { name: 'Save feature' }).click();
    await expect(page).toHaveURL(/\/qa-agent\/features\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Listed files', { exact: true })).toBeVisible();
    await expect(page.getByTestId('changed-files')).toContainText('backend/validators/captureValidator.js');
    await expect(page.getByTestId('missing-requirements')).toContainText('Detected from code changes only');
    await expect(page.getByRole('button', { name: 'Detect changes again' })).toBeVisible();

    // Changing the input after detecting requires detecting again.
    await page.goto('/qa-agent/features/new');
    await page.getByText('List of files', { exact: true }).click();
    await page.getByLabel('Changed files').fill('backend/app.js');
    await page.getByRole('button', { name: 'Detect changes' }).click();
    await expect(page.getByTestId('changed-files')).toContainText('backend/app.js');
    await page.getByLabel('Changed files').fill('backend/server.js');
    await expect(page.getByRole('button', { name: 'Save feature' })).toBeDisabled();
  });

  test('QE-04: detecting a real commit lists its files and suggests its subject as the name', async ({ page }) => {
    await page.goto('/qa-agent/features/new');
    await page.getByText('Git commit', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Commit', exact: true }).fill('f2a94e2');
    await page.getByRole('button', { name: 'Detect changes' }).click();

    await expect(page.getByTestId('changed-files').getByRole('row')).toHaveCount(9); // header + 8 files
    await expect(page.getByTestId('impact-details')).toContainText('fix(api): make capture status read-only and strip NUL characters');
    await expect(page.getByLabel('Feature name')).toHaveValue('fix(api): make capture status read-only and strip NUL characters');

    await page.getByRole('combobox', { name: 'Commit', exact: true }).fill('no-such-commit');
    await page.getByRole('button', { name: 'Detect changes' }).click();
    await expect(page.getByText('"no-such-commit" is not a branch or commit in this repository.')).toBeVisible();
  });

  test('QE-05: the list searches by ID or name; deleting asks first and removes the feature', async ({ page }) => {
    await page.goto('/qa-agent/features');
    await page.getByPlaceholder('Search by ID or name…').fill('otp');
    await expect(page.getByTestId('feature-table').getByRole('link')).toHaveText(['Login with OTP']);
    await page.getByPlaceholder('Search by ID or name…').fill('nothing like this');
    await expect(page.getByText('No features match your search')).toBeVisible();
    await page.getByPlaceholder('Search by ID or name…').fill('');

    await page.getByRole('link', { name: 'Login with OTP' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Your code and git history are not changed.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Login with OTP' })).toBeVisible();

    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete feature' }).click();
    await expect(page).toHaveURL(/\/qa-agent\/features$/);
    await expect(page.getByRole('link', { name: 'Login with OTP' })).toHaveCount(0);
  });

  test('QE-06: an unknown feature shows "not found"', async ({ page }) => {
    await page.goto('/qa-agent/features/00000000-0000-4000-8000-000000000000');
    await expect(page.getByText('Feature not found')).toBeVisible();
  });
});

// ---------- Phase 2: requirement analysis and test cases (AI = tests/mocks/fakeGeminiServer.js) ----------

async function createFeature(request, name, extra = {}) {
  const response = await request.post(api('/api/qa-agent/features'), {
    data: {
      name,
      description: 'Users sign in with a one-time code.',
      acceptanceCriteria: [{ text: 'A valid code logs the user in' }, { text: 'An expired code shows an error' }],
      ...extra,
    },
  });
  return response.json();
}

test.describe('AI QA Agent test cases', () => {
  test.beforeAll(async ({ request }) => {
    await deleteAllFeatures(request);
  });

  test('QE-07: test cases are generated from a feature, with the requirement analysis', async ({ page, request }) => {
    const feature = await createFeature(request, 'Otp login');
    await page.goto('/qa-agent/generate');
    await expect(page.getByRole('heading', { level: 1, name: 'Generate Test Cases' })).toBeVisible();
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Generate Test Cases');
    const button = page.getByRole('button', { name: 'Generate test cases' });
    await expect(button).toBeDisabled();

    await page.getByLabel('Feature').selectOption(feature.id);
    await expect(page).toHaveURL(new RegExp(`feature=${feature.id}`));
    const readiness = page.getByTestId('generation-readiness');
    await expect(readiness).toContainText('Has written requirements');
    await expect(readiness).toContainText('2 acceptance criteria');

    await page.getByLabel('Guidance for the AI (optional)').fill('Focus on errors');
    await button.click();
    const result = page.getByTestId('generation-result');
    await expect(result).toContainText('3 draft test cases created');
    await expect(result.getByTestId('test-case-table').getByRole('row')).toHaveCount(4); // header + 3
    await expect(result.getByTestId('test-case-table').getByText('Needs review')).toHaveCount(1);
    await expect(result.getByTestId('requirement-analysis')).toContainText('Otp login: 2 acceptance criteria to verify.');
    await expect(result.getByTestId('open-questions')).toContainText('Which error message is shown for invalid input?');

    // The feature page shows the counts and the same analysis.
    await page.goto(`/qa-agent/features/${feature.id}`);
    await expect(page.getByTestId('feature-case-counts')).toHaveText('3 total · 0 approved · 3 draft');
    await expect(page.getByTestId('requirement-analysis')).toContainText('Business rules');
    await page.getByTestId('scenarios').locator('summary').click();
    await expect(page.getByTestId('scenarios')).toContainText('Covers AC-1');
  });

  test('QE-08: a feature without requirements cannot be sent; AI errors are shown and nothing is saved', async ({ page, request }) => {
    const empty = await (await request.post(api('/api/qa-agent/features'), { data: { name: 'Nothing written' } })).json();
    await page.goto(`/qa-agent/generate?feature=${empty.id}`);
    await expect(page.getByTestId('generation-readiness')).toContainText('No description, requirements or acceptance criteria yet');
    await expect(page.getByRole('button', { name: 'Generate test cases' })).toBeDisabled();

    const limited = await createFeature(request, 'Busy AI [mock:rate-limit]');
    await page.goto(`/qa-agent/generate?feature=${limited.id}`);
    await page.getByRole('button', { name: 'Generate test cases' }).click();
    await expect(page.getByTestId('generation-error')).toHaveText('The AI service rate limit was reached. Please wait a minute and try again.');
    await expect(page.getByTestId('generation-result')).toHaveCount(0);

    await page.goto(`/qa-agent/features/${limited.id}`);
    await expect(page.getByTestId('feature-case-counts')).toHaveText('0 total · 0 approved · 0 draft');
    await expect(page.getByTestId('last-run-failed')).toContainText('AI_RATE_LIMITED');
  });

  test('QE-09: the repository filters, approves in bulk, exports and deletes drafts only', async ({ page }) => {
    await page.goto('/qa-agent/test-cases');
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Test Case Repository');
    const table = page.getByTestId('test-case-table');
    await expect(table.getByRole('row')).toHaveCount(4);

    await page.getByLabel('Type').selectOption('api');
    await expect(table.getByRole('row')).toHaveCount(2);
    await expect(page).toHaveURL(/testType=api/);
    await page.getByLabel('Type').selectOption('');
    await page.getByLabel('Needs review only').click();
    await expect(page.getByLabel('Needs review only')).toBeChecked();
    await expect(table.getByRole('row')).toHaveCount(2);
    await page.getByLabel('Needs review only').click();
    await expect(page.getByLabel('Needs review only')).not.toBeChecked();
    await expect(table.getByRole('row')).toHaveCount(4);

    // Approve two cases.
    const titles = await table.locator('a.cell-title').allTextContents();
    await table.getByRole('checkbox', { name: /^Select TC_/ }).nth(0).check();
    await table.getByRole('checkbox', { name: /^Select TC_/ }).nth(1).check();
    await expect(page.getByTestId('bulk-actions')).toContainText('2 selected');
    await page.getByTestId('bulk-actions').getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('bulk-result')).toHaveText('Approved 2 test case(s).');
    await page.getByLabel('Status').selectOption('approved');
    await expect(table.locator('a.cell-title')).toHaveText(titles.slice(0, 2));

    // Export what the filter shows.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'CSV' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^bugsnap-test-cases-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = (await (await file.createReadStream()).toArray()).join('');
    expect(csv.match(/"TC_/g)).toHaveLength(2);
    const excel = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Excel' }).click();
    expect((await excel).suggestedFilename()).toMatch(/\.xlsx$/);

    // Delete drafts: approved cases in the selection are kept.
    await page.getByLabel('Status').selectOption('');
    await table.getByRole('checkbox', { name: 'Select all test cases' }).check();
    await page.getByTestId('bulk-actions').getByRole('button', { name: 'Delete drafts' }).click();
    await expect(page.getByRole('dialog')).toContainText('2 approved case(s) in the selection are kept.');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete drafts' }).click();
    await expect(page.getByTestId('bulk-result')).toContainText('Deleted 1 draft(s).');
    await expect(table.getByRole('row')).toHaveCount(3);
  });

  test('QE-10: a test case can be edited, approved, reopened, regenerated and deleted', async ({ page, request }) => {
    const feature = await createFeature(request, 'Edit flow');
    const { testCases } = await (await request.post(api(`/api/qa-agent/features/${feature.id}/generate`), { data: {} })).json();
    await page.goto(`/qa-agent/test-cases/${testCases[0].id}`);
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Test Case Repository');
    await expect(page.getByTestId('case-key')).toHaveText(testCases[0].caseKey);
    await expect(page.getByTestId('requirement-refs')).toHaveText('AC-1');

    // Edit.
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Title').fill('Valid code opens the dashboard');
    await page.getByLabel('Steps').fill('Open the login page\nEnter a valid code\nPress Sign in');
    await page.getByLabel('Requirement references').fill('AC-1, AC-9');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Unknown requirement reference: AC-9.', { exact: false })).toBeVisible();
    await page.getByLabel('Requirement references').fill('AC-1, AC-2');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Valid code opens the dashboard' })).toBeVisible();
    await expect(page.getByTestId('test-case-steps').getByRole('listitem')).toHaveText(['Open the login page', 'Enter a valid code', 'Press Sign in']);
    await expect(page.getByTestId('requirement-refs')).toHaveText('AC-1, AC-2');
    await expect(page.getByText('Version 2')).toBeVisible();

    // Approve, then reopen.
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('case-status')).toHaveText('Approved');
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Reopen as draft' }).click();
    await expect(page.getByTestId('case-status')).toHaveText('Draft');

    // Regenerate with guidance.
    await page.getByRole('button', { name: 'Regenerate' }).click();
    await page.getByRole('dialog').getByLabel('Guidance for the AI (optional)').fill('Mention the error text');
    await page.getByRole('dialog').getByRole('button', { name: 'Regenerate' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Rewritten: Valid code opens the dashboard' })).toBeVisible();
    await expect(page.getByTestId('test-case-view')).toContainText('Rewritten following: Mention the error text');

    // Delete.
    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete test case' }).click();
    await expect(page).toHaveURL(/\/qa-agent\/test-cases$/);
    await page.goto(`/qa-agent/test-cases/${testCases[0].id}`);
    await expect(page.getByText('Test case not found')).toBeVisible();
  });
});

// ---------- Phase 3: automation and real runs (QA instance of the 5101 backend: 5142/5143) ----------

test.describe('AI QA Agent automation and runs', () => {
  test.describe.configure({ timeout: 300_000 });

  test('QE-11: approved cases are automated, run for real, and their results and screenshots shown', async ({ page, request }) => {
    const feature = await createFeature(request, 'Dashboard checks', {
      acceptanceCriteria: [{ text: 'Dashboard loads' }, { text: 'Broken check [mock:fail-run]' }, { text: 'Creates data [mock:mutating]' }],
    });
    const { testCases } = await (await request.post(api(`/api/qa-agent/features/${feature.id}/generate`), { data: {} })).json();
    await request.post(api('/api/qa-agent/test-cases/approve'), { data: { ids: testCases.map((c) => c.id) } });
    const [ok, broken, mutating] = testCases;

    await page.goto(`/qa-agent/automation?featureId=${feature.id}`);
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Automation');
    await expect(page.getByTestId('qa-environment')).toContainText('bugsnap_ai_qa_run_dashboard_test');
    const table = page.getByTestId('automation-table');
    await expect(table.getByRole('row')).toHaveCount(5); // header + 3 automatable + 1 manual
    await expect(table.getByText('Manual only')).toHaveCount(1);
    await expect(table.getByText('Not generated')).toHaveCount(3);

    // Generate automation for the three automatable cases.
    for (const c of [ok, broken, mutating]) await table.getByRole('checkbox', { name: `Select ${c.caseKey}` }).check();
    await page.getByTestId('automation-actions').getByRole('button', { name: 'Generate automation' }).click();
    await expect(page.getByTestId('automation-progress')).toBeVisible();
    await expect(page.getByTestId('automation-result')).toHaveText('Generated automation for 3 test case(s): 3 validated.', { timeout: 120_000 });
    await expect(table.getByText('Validated')).toHaveCount(3);
    await expect(table.getByText('Needs approval')).toHaveCount(1);
    await expect(page.getByTestId('qa-environment-status')).toHaveText('Running');

    // Run them: the data-changing case must be approved in the dialog.
    for (const c of [ok, broken, mutating]) await table.getByRole('checkbox', { name: `Select ${c.caseKey}` }).check();
    await page.getByTestId('automation-actions').getByRole('button', { name: 'Run 3' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Executed by (optional)').fill('E2E tester');
    await dialog.getByRole('button', { name: 'Start run' }).click();
    await expect(dialog).toContainText('Destructive test cases need your approval before they run.');
    await dialog.getByLabel(`Approve ${mutating.caseKey}: ${mutating.title}`).check();
    await dialog.getByRole('button', { name: 'Start run' }).click();

    await expect(page).toHaveURL(/\/qa-agent\/runs\/[0-9a-f-]{36}$/);
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Test Runs');
    await expect(page.getByText('Executed by E2E tester')).toBeVisible();
    await expect(page.getByTestId('run-status')).toHaveText('Failed', { timeout: 180_000 });
    await expect(page.getByTestId('run-passed')).toHaveText('2');
    await expect(page.getByTestId('run-failed')).toHaveText('1');
    await expect(page.getByTestId('run-total')).toHaveText('3');
    const failed = page.getByTestId('run-result').filter({ hasText: broken.caseKey });
    await expect(failed.getByTestId('result-status')).toHaveText('Failed');
    await expect(failed.getByTestId('failed-step')).toHaveText('Failed at step 5: A heading that does not exist');
    await expect(failed.getByTestId('result-error')).toContainText('This heading does not exist');
    const screenshot = failed.getByRole('img', { name: `Screenshot when ${broken.caseKey} failed` });
    await expect(screenshot).toBeVisible();
    expect(await screenshot.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    // Phase 6: a Playwright trace is kept for the failed test only.
    await expect(failed.getByTestId('result-trace')).toContainText('Download Playwright trace (.zip)');
    await expect(page.getByTestId('result-trace')).toHaveCount(1);
    await expect(page.getByTestId('run-environment')).toContainText('bugsnap_ai_qa_run_dashboard_test');
    const runUrl = page.url();

    // Phase 4: what the browser recorded, the AI failure analysis and a BugSnap bug — each on request.
    await expect(failed.getByTestId('result-evidence')).toContainText('http://localhost:5143/');
    await expect(failed.getByTestId('failure-analysis')).toHaveCount(0);
    await failed.getByRole('button', { name: 'Analyse failure' }).click();
    await expect(failed.getByTestId('analysis-classification')).toHaveText('Product defect');
    await expect(failed.getByTestId('analysis-signals')).toContainText('first run of this test case version');
    await expect(failed.getByTestId('analysis-recommendation')).toHaveText('Report the defect to the developers.');
    await expect(failed.getByRole('button', { name: 'Analyse again' })).toBeVisible();
    await failed.getByRole('button', { name: 'Create BugSnap bug' }).click();
    await expect(failed.getByTestId('result-defect')).toContainText('BugSnap bug created');
    await expect(failed.getByRole('button', { name: 'Create BugSnap bug' })).toHaveCount(0);
    await failed.getByRole('link', { name: 'open the bug' }).click();
    await expect(page).toHaveURL(new RegExp('/captures/[0-9a-f-]{36}$'));
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${broken.caseKey} fails:`);
    await page.goto(runUrl);

    // The run is listed; the test case page shows its plan and compiled test.
    await page.goto('/qa-agent/runs');
    await expect(page.getByTestId('runs-table').getByRole('row')).toHaveCount(2);
    await expect(page.getByTestId('runs-table')).toContainText('2 passed · 1 failed · 3 total');

    await page.goto(`/qa-agent/test-cases/${ok.id}`);
    const automation = page.getByTestId('test-case-automation');
    await expect(automation.getByTestId('script-status')).toHaveText('Validated');
    await expect(automation.getByTestId('plan-steps').getByRole('listitem')).toHaveCount(4);
    await expect(automation.getByTestId('plan-steps')).toContainText('Open the dashboard (Open /');
    await automation.getByText(`Playwright TypeScript (${ok.caseKey}.spec.ts)`).click();
    await expect(automation.getByTestId('script-code')).toContainText(`test("${ok.caseKey}: ${ok.title}"`);

    // The overview counts the run.
    await page.goto('/qa-agent');
    await expect(page.getByTestId('qa-stat-runs')).toHaveText('1');
    await expect(page.getByTestId('qa-stat-failed-runs')).toHaveText('1');
    await expect(page.getByTestId('qa-stat-analyses')).toHaveText('1');
    await expect(page.getByTestId('qa-stat-defects')).toHaveText('1');

    // Re-run only the failed test.
    await page.goto(runUrl);
    await page.getByTestId('rerun-failed').click();
    await expect(page).not.toHaveURL(runUrl);
    await expect(page.getByTestId('run-total')).toHaveText('1');
    await expect(page.getByTestId('run-status')).toHaveText('Failed', { timeout: 180_000 });
    await expect(page.getByTestId('run-result')).toContainText(broken.caseKey);

    // Phase 5: the execution report of the re-run, compared with the first run.
    await page.getByTestId('view-report').click();
    await expect(page).toHaveURL(new RegExp('/qa-agent/runs/[0-9a-f-]{36}/report$'));
    await expect(page.getByTestId('report-verdict')).toHaveText('Not ready');
    await expect(page.getByTestId('report-summary')).toContainText('executed 1 of 1 test case');
    await expect(page.getByTestId('report-build')).toContainText('v1.0.0');
    await expect(page.getByTestId('report-failed')).toContainText(broken.caseKey);
    await expect(page.getByTestId('compare-persistent')).toContainText(broken.caseKey);
    await expect(page.getByTestId('compare-removed')).toContainText(ok.caseKey);
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('report-downloads').getByRole('button', { name: 'PDF' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(new RegExp('^RUN-[0-9]+-execution-report[.]pdf$'));
    await expect(page.getByText(`Downloaded ${download.suggestedFilename()}.`)).toBeVisible();

    // History: both runs with their build; compare them.
    await page.goto('/qa-agent/history');
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Execution History');
    const history = page.getByTestId('history-table');
    await expect(history.getByRole('row')).toHaveCount(3);
    for (const box of await history.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Compare selected runs' }).click();
    await expect(page.getByTestId('compare-persistent')).toContainText(broken.caseKey);
    await expect(page.getByTestId('comparison-metrics')).toContainText('Pass %');

    await page.goto('/qa-agent/reports');
    await expect(page.getByTestId('history-table').getByRole('row')).toHaveCount(3);

    // The quality dashboard on the overview.
    await page.goto('/qa-agent');
    const dashboard = page.getByTestId('quality-dashboard');
    await expect(dashboard.getByTestId('qa-dash-runs')).toContainText('2');
    await expect(dashboard.getByTestId('qa-dash-active-defects')).toContainText('1');
    await expect(dashboard.getByTestId('qa-dash-failed')).toContainText('1');
    await expect(dashboard.getByTestId('chart-trend').locator('.viz-column-slot')).toHaveCount(2);
    await dashboard.getByTestId('chart-trend').locator('.viz-column-slot').last().hover();
    await expect(page.getByRole('tooltip')).toContainText('Failed');
    await dashboard.getByTestId('chart-pass-fail').getByText('Show as table').click();
    await expect(dashboard.getByTestId('chart-pass-fail').getByRole('table')).toContainText('Failed');
  });

  test('QE-12: the agent runs a feature from the Live Execution Monitor; failures and settings have their own pages', async ({ page, request }) => {
    const feature = await createFeature(request, 'Agent monitor', {
      acceptanceCriteria: [{ text: 'Dashboard loads' }, { text: 'Broken check [mock:fail-run]' }, { text: 'Creates data [mock:mutating]' }],
    });
    await page.goto('/qa-agent/monitor');
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Live Execution Monitor');
    await page.getByRole('combobox').first().selectOption({ label: `${feature.featureKey} · ${feature.name}` });
    await page.getByLabel('Executed by (optional)').fill('E2E agent');
    await page.getByRole('button', { name: 'Start the agent' }).click();

    // It generates test cases and stops for a person to approve them.
    const job = page.getByTestId('agent-job');
    await expect(job.getByTestId('agent-job-status')).toHaveText('Waiting for you', { timeout: 60_000 });
    await expect(page.getByTestId('agent-waiting')).toContainText('Review the generated test cases');
    await expect(job.getByTestId('stage-generate')).toContainText('Done');
    const { testCases } = await (await request.get(api(`/api/qa-agent/test-cases?featureId=${feature.id}`))).json();
    await request.post(api('/api/qa-agent/test-cases/approve'), { data: { ids: testCases.map((c) => c.id) } });
    await page.getByTestId('agent-waiting').getByRole('button', { name: 'Continue' }).click();

    // Automation is validated; the data-changing test waits for approval, given here.
    await expect(page.getByTestId('agent-waiting')).toContainText('Approve destructive tests', { timeout: 120_000 });
    await expect(job.getByTestId('stage-validate')).toContainText('3 tests ready to run');
    const mutating = testCases.find((c) => c.title.includes('Creates data'));
    const broken = testCases.find((c) => c.title.includes('Broken check'));
    await page.getByLabel(`Approve ${mutating.caseKey}: ${mutating.title}`).check();
    await page.getByTestId('agent-waiting').getByRole('button', { name: 'Continue' }).click();

    // It runs for real, analyses the failure and proposes, but does not create, a bug.
    await expect(job.getByTestId('agent-job-status')).toHaveText('Completed', { timeout: 200_000 });
    await expect(job.getByTestId('stage-approveDestructive')).toContainText('1 approved');
    await expect(job.getByTestId('stage-execute')).toContainText('2 passed, 1 failed');
    await expect(job.getByTestId('stage-evidence')).toContainText('1 trace');
    await expect(job.getByTestId('stage-analyzeFailures')).toContainText('Analysed 1 of 1 failure');
    await expect(job.getByTestId('stage-defects')).toContainText(`${broken.caseKey}: ${broken.title}`);
    await expect(job.getByTestId('stage-defects')).toContainText('No bug was created automatically.');
    await expect(job.getByTestId('stage-report')).toContainText('Not ready');
    await expect(page.getByTestId('agent-jobs-table')).toContainText('Completed');
    await expect(job.getByText('E2E agent', { exact: false })).toBeVisible();

    // Defect Analysis lists every failure with its classification and bug.
    await page.goto('/qa-agent/defects');
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Defect Analysis');
    const failures = page.getByTestId('failures-table');
    await expect(failures.getByRole('row').filter({ hasText: broken.caseKey })).toContainText('Product defect');
    await expect(page.getByTestId('qa-def-product')).not.toContainText('—');
    await page.getByLabel('Filter by classification').selectOption('test_issue');
    await expect(page).toHaveURL(new RegExp('classification=test_issue'));
    await expect(page.getByText('No test failure matches.')).toBeVisible();
    await page.getByLabel('Filter by classification').selectOption('product_defect');
    await expect(failures.getByRole('row').filter({ hasText: broken.caseKey })).toHaveCount(1);

    // Agent Settings shows the real configuration, read-only.
    await page.goto('/qa-agent/settings');
    await expect(nav(page).locator('.nav-item.active')).toHaveText('Agent Settings');
    await expect(page.getByTestId('settings-environment')).toContainText('bugsnap_ai_qa_run_dashboard_test');
    await expect(page.getByTestId('settings-execution')).toContainText('On failure (not masked; QA test data only)');
    await expect(page.getByTestId('settings-ai')).toContainText('Configured');
    await expect(page.locator('main').getByRole('button', { name: 'Save' })).toHaveCount(0);
  });
});
