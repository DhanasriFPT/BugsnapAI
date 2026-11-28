// Milestone 7: report review, approval and export.
//   GET  /api/captures/:id/report                 newest report (AI draft + review)
//   PUT  /api/captures/:id/report                 save the reviewer's edits
//   POST /api/captures/:id/report/approve         explicit approval
//   POST /api/captures/:id/report/reopen          approved → reviewed
//   GET  /api/captures/:id/report/export.json|pdf exports of the approved report
import { test, expect } from '@playwright/test';
import { buildCapture } from '../helpers/captureData.js';
import { readPdf } from '../helpers/pdfText.js';

async function createAnalyzedCapture(request, overrides = {}) {
  const created = await request.post('/api/captures', { data: buildCapture(overrides) });
  expect(created.status()).toBe(201);
  const capture = await created.json();
  const analyzed = await request.post(`/api/captures/${capture.id}/analyze`);
  expect(analyzed.status()).toBe(201);
  return { capture, report: await analyzed.json() };
}

const getReport = async (request, id) => (await request.get(`/api/captures/${id}/report`)).json();
const getCapture = async (request, id) => (await request.get(`/api/captures/${id}`)).json();
const save = (request, id, revision, report) => request.put(`/api/captures/${id}/report`, { data: { revision, report } });
const approve = (request, id, revision, confirm = true) =>
  request.post(`/api/captures/${id}/report/approve`, { data: { confirm, revision } });

/** A complete review that can be approved. */
function completeReview(overrides = {}) {
  return {
    title: 'Checkout total is wrong after applying a coupon',
    description: 'After applying the SPRING coupon the order total is not updated and a TypeError is thrown.',
    reproductionSteps: ['Open https://shop.example.com/checkout', 'Apply coupon SPRING', 'Look at the order total'],
    expectedResult: 'The total is reduced by 10%.',
    actualResult: 'The total stays the same and an error banner is shown.',
    severity: 'critical',
    priority: 'highest',
    observedEvidence: [
      { fact: 'TypeError: x is undefined was thrown at app.js:10:5', source: 'javascript_errors' },
      { fact: 'Reproduced twice on staging', source: 'reviewer' },
    ],
    possibleCauses: [{ hypothesis: 'The coupon response is read before it has loaded.', confidence: 'medium', basedOn: 'The TypeError.' }],
    ...overrides,
  };
}

/** Saves a complete review and approves it. */
async function approveCapture(request, id, overrides = {}) {
  const saved = await save(request, id, 0, completeReview(overrides));
  expect(saved.status()).toBe(200);
  const approved = await approve(request, id, (await saved.json()).revision);
  expect(approved.status()).toBe(200);
  return approved.json();
}

async function expectError(response, status, code) {
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(body.error.code).toBe(code);
  return body.error;
}

test.describe('Report review (Screen 7 API)', () => {
  test('M7-01: the AI draft loads with an empty review, as status draft', async ({ request }) => {
    const { capture, report } = await createAnalyzedCapture(request, { title: 'Load the draft' });

    const loaded = await getReport(request, capture.id);

    expect(loaded).toMatchObject({ status: 'draft', revision: 0, review: null, priority: null, reviewedAt: null, approvedAt: null });
    expect(loaded.report).toEqual(report.report); // the original AI draft
  });

  test('M7-02: saving edits stores the review, marks it reviewed and keeps the AI draft', async ({ request }) => {
    const { capture, report } = await createAnalyzedCapture(request, { title: 'Save my edits' });

    const response = await save(request, capture.id, 0, completeReview({ severity: 'low', priority: 'medium' }));

    expect(response.status()).toBe(200);
    const saved = await response.json();
    expect(saved).toMatchObject({ status: 'reviewed', revision: 1, severity: 'low', priority: 'medium', approvedAt: null });
    expect(saved.reviewedAt).toBeTruthy();
    expect(saved.review).toEqual(completeReview({ severity: 'low', priority: 'medium' }));
    // Traceability: the AI draft and how it was made are unchanged.
    expect(saved.report).toEqual(report.report);
    expect(saved.meta).toEqual(report.meta);
    expect(saved.version).toBe(1);
  });

  test('M7-03: saved changes persist (a fresh read returns them)', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Persist my edits' });
    const saved = await (await save(request, capture.id, 0, completeReview({ title: 'Edited title persists' }))).json();

    const reloaded = await getReport(request, capture.id);

    expect(reloaded).toEqual(saved);
    expect(reloaded.review.title).toBe('Edited title persists');
  });

  test('M7-04: text is trimmed and cleared list rows are dropped', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Tidy rows' });

    const saved = await (
      await save(request, capture.id, 0, {
        title: '  Padded title  ',
        reproductionSteps: ['  Step one ', '', '   '],
        observedEvidence: [{ fact: '', source: 'page' }, { fact: 'Kept fact' }],
        possibleCauses: [{ hypothesis: '', basedOn: '' }],
        unknownField: 'ignored',
      })
    ).json();

    expect(saved.review).toEqual({
      title: 'Padded title',
      description: '',
      reproductionSteps: ['Step one'],
      expectedResult: '',
      actualResult: '',
      severity: '',
      priority: '',
      observedEvidence: [{ fact: 'Kept fact', source: 'reviewer' }],
      possibleCauses: [],
    });
    expect(saved.severity).toBeNull();
  });

  test('M7-05: invalid edits are rejected field by field and nothing is saved', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Reject bad edits' });

    const error = await expectError(
      await save(request, capture.id, 0, {
        title: '   ',
        description: 'x'.repeat(5001),
        severity: 'urgent',
        priority: 'p1',
        reproductionSteps: 'not a list',
        observedEvidence: [{ fact: 'ok', source: 'made-up' }],
        possibleCauses: [{ hypothesis: '', basedOn: 'orphan reason', confidence: 'sure' }],
      }),
      400,
      'VALIDATION_FAILED'
    );

    expect(error.details.map((d) => d.field).sort()).toEqual([
      'description', 'observedEvidence[0].source', 'possibleCauses[0].confidence', 'possibleCauses[0].hypothesis',
      'priority', 'reproductionSteps', 'severity', 'title',
    ]);
    expect(await getReport(request, capture.id)).toMatchObject({ status: 'draft', revision: 0, review: null });

    await expectError(await request.put(`/api/captures/${capture.id}/report`, { data: { report: completeReview() } }), 400, 'VALIDATION_FAILED');
  });

  test('M7-06: a stale revision is refused (no lost updates between tabs)', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Two tabs' });
    expect((await save(request, capture.id, 0, completeReview({ title: 'Tab A' }))).status()).toBe(200);

    const error = await expectError(await save(request, capture.id, 0, completeReview({ title: 'Tab B' })), 409, 'REPORT_CONFLICT');

    expect(error.message).toContain('your changes were not saved');
    expect((await getReport(request, capture.id)).review.title).toBe('Tab A');
  });

  test('M7-07: missing report and invalid IDs', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: buildCapture({ title: 'Never analyzed' }) })).json();
    await expectError(await save(request, created.id, 0, completeReview()), 404, 'REPORT_NOT_FOUND');
    await expectError(await approve(request, created.id, 0), 404, 'REPORT_NOT_FOUND');
    expect((await save(request, '00000000-0000-4000-8000-000000000000', 0, completeReview())).status()).toBe(404);
    expect((await save(request, 'not-a-uuid', 0, completeReview())).status()).toBe(400);
  });
});

test.describe('Report lookup without a report', () => {
  test('M7-30: "not analyzed yet" is 404 by default and 204 with ?optional=true; unknown captures stay 404', async ({ request }) => {
    const created = await request.post('/api/captures', { data: buildCapture({ title: 'Never analyzed' }) });
    const { id } = await created.json();

    const strict = await request.get(`/api/captures/${id}/report`);
    expect(strict.status()).toBe(404);
    expect((await strict.json()).error.code).toBe('REPORT_NOT_FOUND');

    const optional = await request.get(`/api/captures/${id}/report?optional=true`);
    expect(optional.status()).toBe(204);
    expect(await optional.text()).toBe('');

    const missing = await request.get('/api/captures/00000000-0000-4000-8000-000000000000/report?optional=true');
    expect(missing.status()).toBe(404);
    expect((await missing.json()).error.code).toBe('NOT_FOUND');

    const jira = await request.get(`/api/captures/${id}/jira?optional=true`);
    expect(jira.status()).toBe(204);
  });
});

test.describe('Report approval', () => {
  test('M7-08: approval must be confirmed explicitly', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Confirm first' });
    await save(request, capture.id, 0, completeReview());

    await expectError(await approve(request, capture.id, 1, false), 400, 'APPROVAL_NOT_CONFIRMED');
    await expectError(await request.post(`/api/captures/${capture.id}/report/approve`, { data: { revision: 1 } }), 400, 'APPROVAL_NOT_CONFIRMED');
    expect((await getReport(request, capture.id)).status).toBe('reviewed');
  });

  test('M7-09: an unreviewed AI draft cannot be approved', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Approve without review' });

    const error = await expectError(await approve(request, capture.id, 0), 422, 'REPORT_INCOMPLETE');

    expect(error.details).toEqual([{ field: 'report', message: 'Save the report before approving it.' }]);
    expect((await getReport(request, capture.id)).status).toBe('draft');
  });

  test('M7-10: an incomplete report cannot be approved, and says what is missing', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Incomplete report' });
    await save(request, capture.id, 0, completeReview({
      description: '', reproductionSteps: [], expectedResult: ' ', actualResult: '', severity: '', priority: '', observedEvidence: [],
    }));

    const error = await expectError(await approve(request, capture.id, 1), 422, 'REPORT_INCOMPLETE');

    expect(error.details.map((d) => d.field)).toEqual([
      'description', 'reproductionSteps', 'expectedResult', 'actualResult', 'severity', 'priority', 'observedEvidence',
    ]);
    expect((await getReport(request, capture.id)).status).toBe('reviewed');
    expect((await getCapture(request, capture.id)).status).toBe('analyzed');
  });

  test('M7-11: approval works and marks the capture approved', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Approve me' });

    const approved = await approveCapture(request, capture.id);

    expect(approved).toMatchObject({ status: 'approved', revision: 2, priority: 'highest', severity: 'critical' });
    expect(Date.parse(approved.approvedAt)).not.toBeNaN();
    expect(await getReport(request, capture.id)).toEqual(approved);
    expect((await getCapture(request, capture.id)).status).toBe('approved');
  });

  test('M7-12: an approved report is read-only and cannot be re-analyzed', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Locked report' });
    const approved = await approveCapture(request, capture.id);

    await expectError(await save(request, capture.id, approved.revision, completeReview({ title: 'Sneaky edit' })), 409, 'REPORT_APPROVED');
    await expectError(await approve(request, capture.id, approved.revision), 409, 'REPORT_APPROVED');
    await expectError(await request.post(`/api/captures/${capture.id}/analyze`), 409, 'REPORT_APPROVED');

    expect(await getReport(request, capture.id)).toEqual(approved);
  });

  test('M7-13: reopening an approved report allows editing again', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Reopen me' });
    const approved = await approveCapture(request, capture.id);

    const response = await request.post(`/api/captures/${capture.id}/report/reopen`, { data: { revision: approved.revision } });

    expect(response.status()).toBe(200);
    const reopened = await response.json();
    expect(reopened).toMatchObject({ status: 'reviewed', approvedAt: null, revision: approved.revision + 1 });
    expect((await getCapture(request, capture.id)).status).toBe('analyzed');
    expect((await save(request, capture.id, reopened.revision, completeReview({ title: 'Fixed after reopening' }))).status()).toBe(200);
    await expectError(await request.post(`/api/captures/${capture.id}/report/reopen`, { data: {} }), 409, 'REPORT_NOT_APPROVED');
  });

  test('M7-14: the captured evidence is never changed by review or approval', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Evidence stays' });
    const before = await getCapture(request, capture.id);

    await approveCapture(request, capture.id, { title: 'A different title', description: 'Different text' });

    const after = await getCapture(request, capture.id);
    const { status: _s1, updatedAt: _u1, ...evidenceBefore } = before;
    const { status: _s2, updatedAt: _u2, ...evidenceAfter } = after;
    expect(evidenceAfter).toEqual(evidenceBefore);
    expect((await request.get(`/api/captures/${capture.id}/screenshot`)).status()).toBe(200);
  });

  test('M7-15: re-analyzing a reviewed report starts a new draft version', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Second opinion' });
    await save(request, capture.id, 0, completeReview());

    const second = await request.post(`/api/captures/${capture.id}/analyze`);

    expect(second.status()).toBe(201);
    expect(await getReport(request, capture.id)).toMatchObject({ version: 2, status: 'draft', review: null, revision: 0 });
  });
});

test.describe('Report export (Screen 8 API)', () => {
  test('M7-16: only approved reports can be exported', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Not approved yet' });
    await save(request, capture.id, 0, completeReview());

    for (const format of ['json', 'pdf']) {
      await expectError(await request.get(`/api/captures/${capture.id}/report/export.${format}`), 409, 'REPORT_NOT_APPROVED');
    }
  });

  test('M7-17: JSON export is a valid download with the approved content', async ({ request }) => {
    const { capture, report } = await createAnalyzedCapture(request, { title: 'Export as JSON' });
    const approved = await approveCapture(request, capture.id);

    const response = await request.get(`/api/captures/${capture.id}/report/export.json`);

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('application/json; charset=utf-8');
    const shortId = capture.id.split('-')[0];
    expect(response.headers()['content-disposition']).toBe(`attachment; filename="bugsnap-report-${shortId}-v1.json"`);
    expect(response.headers()['cache-control']).toBe('no-store');

    const exported = JSON.parse(await response.text()); // valid JSON
    const review = completeReview();
    expect(exported).toMatchObject({
      format: 'bugsnap-ai.bug-report',
      formatVersion: 1,
      report: {
        id: approved.id,
        captureId: capture.id,
        version: 1,
        status: 'approved',
        ...review,
        approvedAt: approved.approvedAt,
        reviewedAt: approved.reviewedAt,
      },
      evidence: {
        capturedAt: capture.capturedAt,
        reportedByTester: { title: 'Export as JSON', description: capture.description },
        page: capture.page,
        environment: { browser: 'Google Chrome 157.0.8103.51', operatingSystem: 'Windows 11', viewport: '1366x633' },
        javascriptErrors: { collection: 'collected', count: 1, items: [{ message: 'TypeError: x is undefined', source: 'https://shop.example.com/app.js:10:5' }] },
        screenshotIncluded: false,
      },
      traceability: {
        source: 'ai',
        aiModel: 'fake-gemini-model',
        aiPromptVersion: 'bug-report-v1',
        aiGeneratedAt: report.createdAt,
        aiSuggestedSeverity: 'high',
      },
      sanitization: { redactedValues: 0, redactedByType: {} },
    });
    expect(exported.traceability.changedFromAiDraft).toEqual(expect.arrayContaining(['title', 'severity', 'observedEvidence']));
    expect(Date.parse(exported.exportedAt)).not.toBeNaN();
    // Internal details are not exported.
    const text = JSON.stringify(exported);
    expect(text).not.toContain('fileName');
    expect(text).not.toContain('.png');
    expect(text).not.toContain('usage');
  });

  test('M7-18: PDF export is a real PDF with the approved content', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'Export as PDF' });
    await approveCapture(request, capture.id);

    const response = await request.get(`/api/captures/${capture.id}/report/export.pdf`);

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('application/pdf');
    expect(response.headers()['content-disposition']).toBe(`attachment; filename="bugsnap-report-${capture.id.split('-')[0]}-v1.pdf"`);
    const body = await response.body();
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');

    const pdf = await readPdf(body);
    const review = completeReview();
    for (const expected of [
      review.title, 'APPROVED', 'Severity: Critical', 'Priority: Highest', review.expectedResult, review.actualResult,
      `1. ${review.reproductionSteps[0]}`, '3. Look at the order total', 'Reproduced twice on staging',
      'The coupon response is read before it has loaded.', 'TypeError: x is undefined', 'https://shop.example.com/checkout',
      'Google Chrome 157.0.8103.51', 'fake-gemini-model', capture.id,
    ]) {
      expect(pdf.flatText, `PDF should contain "${expected}"`).toContain(expected);
    }
    expect(pdf.imageCount).toBe(0); // no screenshot unless asked for
  });

  test('M7-19: the screenshot is added to the PDF only when asked for', async ({ request }) => {
    const { capture } = await createAnalyzedCapture(request, { title: 'PDF with screenshot' });
    await approveCapture(request, capture.id);

    const response = await request.get(`/api/captures/${capture.id}/report/export.pdf?screenshot=true`);

    expect(response.status()).toBe(200);
    const pdf = await readPdf(await response.body());
    expect(pdf.imageCount).toBe(1);
    expect(pdf.flatText).toContain('This PDF includes the screenshot.');
    await expectError(await request.get(`/api/captures/${capture.id}/report/export.pdf?screenshot=yes`), 400, 'VALIDATION_FAILED');
  });

  test('M7-20: sensitive information is redacted in JSON and PDF exports', async ({ request }) => {
    const secrets = {
      email: 'qa.lead@example.com',
      password: 'Winter2026!Secret',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTQ1NiJ9.c2lnbmF0dXJlLXZhbHVlLXR3bw',
      card: '5555 5555 5555 4444',
      apiKey: 'AIzaSyB9876543210zyxwvutsrqponmlkjihg',
      urlToken: 'sess_7f6e5d4c3b2a',
      urlLogin: 'admin:hunter22',
    };
    const { capture } = await createAnalyzedCapture(request, {
      title: 'Redact my exports',
      description: `Logged in as ${secrets.email} with password=${secrets.password} and the page broke completely.`,
      page: { url: `https://${secrets.urlLogin}@shop.example.com/pay?token=${secrets.urlToken}&step=2`, title: 'Pay' },
      jsErrors: {
        included: true,
        status: 'collected',
        droppedCount: 0,
        items: [{ type: 'error', message: `Bad key ${secrets.apiKey}`, source: '', line: 0, column: 0, stack: `Authorization: Bearer ${secrets.jwt}`, timestamp: null }],
      },
    });
    await approveCapture(request, capture.id, {
      description: `Customer ${secrets.email} paid with card ${secrets.card}.`,
      observedEvidence: [{ fact: `Header Authorization: Bearer ${secrets.jwt}`, source: 'reviewer' }],
    });

    const json = await (await request.get(`/api/captures/${capture.id}/report/export.json`)).text();
    const pdf = (await readPdf(await (await request.get(`/api/captures/${capture.id}/report/export.pdf`)).body())).flatText;

    for (const [name, value] of Object.entries(secrets)) {
      expect(json, `JSON must not contain the ${name}`).not.toContain(value);
      expect(pdf, `PDF must not contain the ${name}`).not.toContain(value);
    }
    for (const label of ['[REDACTED_EMAIL]', '[REDACTED_CARD]', 'Bearer [REDACTED_TOKEN]', '[REDACTED_API_KEY]', 'password=[REDACTED]', 'token=[REDACTED]&step=2', '[REDACTED_CREDENTIALS]@shop.example.com']) {
      expect(json).toContain(label);
    }
    for (const label of ['[REDACTED_EMAIL]', '[REDACTED_CARD]', 'token=[REDACTED]']) {
      expect(pdf).toContain(label);
    }
    const exported = JSON.parse(json);
    expect(exported.sanitization.redactedValues).toBeGreaterThanOrEqual(8);
    expect(exported.sanitization.redactedByType).toMatchObject({ email: 2, card_number: 1, api_key: 1, url_credentials: 1 });

    // The stored evidence and review are kept as entered (redaction only affects exports).
    expect((await getCapture(request, capture.id)).description).toContain(secrets.email);
    expect((await getReport(request, capture.id)).review.description).toContain(secrets.card);
  });

  test('M7-21: Unicode (Chinese, Tamil, emoji) is kept in JSON; the PDF prints "?" for it', async ({ request }) => {
    const unicode = { chinese: '结账页面崩溃', tamil: 'பணம் செலுத்துதல் தோல்வி', emoji: 'Checkout 💳🐛 broke', accents: 'Café crème — naïve' };
    const { capture } = await createAnalyzedCapture(request, { title: `Unicode ${unicode.chinese}` });
    await approveCapture(request, capture.id, {
      title: `${unicode.emoji} ${unicode.chinese}`,
      description: `${unicode.tamil}. ${unicode.accents}.`,
      reproductionSteps: [unicode.chinese, unicode.tamil],
    });

    const jsonResponse = await request.get(`/api/captures/${capture.id}/report/export.json`);
    const exported = JSON.parse((await jsonResponse.body()).toString('utf8'));
    expect(exported.report.title).toBe(`${unicode.emoji} ${unicode.chinese}`);
    expect(exported.report.description).toBe(`${unicode.tamil}. ${unicode.accents}.`);
    expect(exported.report.reproductionSteps).toEqual([unicode.chinese, unicode.tamil]);
    expect(exported.evidence.reportedByTester.title).toBe(`Unicode ${unicode.chinese}`);

    // Documented limitation: the built-in PDF fonts are Western European only.
    const pdfResponse = await request.get(`/api/captures/${capture.id}/report/export.pdf`);
    expect(pdfResponse.status()).toBe(200);
    const pdf = await readPdf(await pdfResponse.body());
    expect(pdf.flatText).toContain('Checkout ?? broke ??????');
    expect(pdf.flatText).toContain(unicode.accents);
    expect(pdf.flatText).not.toContain(unicode.chinese);
  });

  test('M7-22: PDF handles long text, many sections and missing optional evidence', async ({ request }) => {
    const words = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(' ');
    const { capture } = await createAnalyzedCapture(request, {
      title: 'Long report',
      expectedResult: '',
      jsErrors: { included: false },
      environment: {},
      page: { url: `https://shop.example.com/${'segment/'.repeat(30)}end`, title: '' },
    });
    await approveCapture(request, capture.id, {
      description: words(600, 'desc'),
      reproductionSteps: Array.from({ length: 30 }, (_, i) => `Step ${i + 1}: ${words(60, 'w')}`),
      observedEvidence: Array.from({ length: 30 }, (_, i) => ({ fact: `Fact ${i + 1}: ${words(60, 'f')}`, source: 'reviewer' })),
      possibleCauses: Array.from({ length: 10 }, (_, i) => ({ hypothesis: `Cause ${i + 1}: ${words(60, 'h')}`, confidence: 'low', basedOn: '' })),
    });

    const response = await request.get(`/api/captures/${capture.id}/report/export.pdf?screenshot=true`);

    expect(response.status()).toBe(200);
    const pdf = await readPdf(await response.body());
    expect(pdf.pages).toBeGreaterThan(5);
    for (const expected of ['desc599', 'Step 30:', 'Fact 30:', 'Cause 10:', 'https://shop.example.com/segment/', 'Not included in this capture.', 'Traceability', `Page ${pdf.pages} of ${pdf.pages}`]) {
      expect(pdf.flatText, `PDF should contain "${expected}"`).toContain(expected);
    }
    expect(pdf.imageCount).toBe(1);
  });
});
