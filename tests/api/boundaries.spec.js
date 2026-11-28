// Milestone 8: boundary and negative tests for the API.
// Every limit is tested AT the limit (accepted) and ONE OVER it (rejected),
// plus malformed input that a buggy or hostile client could send.
import { test, expect } from '@playwright/test';
import { buildCapture } from '../helpers/captureData.js';

const MB = 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const postCapture = (request, overrides) => request.post('/api/captures', { data: buildCapture(overrides) });

async function expectFieldError(response, field) {
  expect(response.status()).toBe(400);
  const body = await response.json();
  expect(body.error.details.map((d) => d.field)).toContain(field);
}

/** A "PNG" of exactly `bytes` bytes (real PNG signature, then padding). */
function pngOfSize(bytes) {
  const buffer = Buffer.alloc(bytes);
  PNG_SIGNATURE.copy(buffer);
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

test.describe('Capture boundaries', () => {
  for (const [field, limit] of [['title', 150], ['description', 5000], ['expectedResult', 2000], ['actualResult', 2000]]) {
    test(`B-01 ${field}: ${limit} characters accepted, ${limit + 1} rejected`, async ({ request }) => {
      const atLimit = await postCapture(request, { [field]: 'a'.repeat(limit) });
      expect(atLimit.status()).toBe(201);
      expect((await atLimit.json())[field]).toHaveLength(limit);

      await expectFieldError(await postCapture(request, { [field]: 'a'.repeat(limit + 1) }), field);
    });
  }

  test('B-02 page URL: 2048 characters accepted, 2049 rejected', async ({ request }) => {
    const base = 'https://shop.example.com/';
    const url = (length) => base + 'p'.repeat(length - base.length);
    expect((await postCapture(request, { page: { url: url(2048), title: 'Long URL' } })).status()).toBe(201);
    await expectFieldError(await postCapture(request, { page: { url: url(2049), title: 'Long URL' } }), 'page.url');
  });

  test('B-03 screenshot: exactly 10 MB accepted, 10 MB + 1 byte rejected', async ({ request }) => {
    test.setTimeout(60_000);
    const atLimit = await postCapture(request, { title: 'Screenshot at the size limit', screenshot: pngOfSize(10 * MB) });
    expect(atLimit.status()).toBe(201);
    expect((await atLimit.json()).screenshot.sizeBytes).toBe(10 * MB);

    const over = await postCapture(request, { screenshot: pngOfSize(10 * MB + 1) });
    await expectFieldError(over, 'screenshot');
    expect((await over.json()).error.details[0].message).toBe('Screenshot must be smaller than 10 MB.');
  });

  test('B-04 JavaScript errors: 100 accepted, 101 rejected', async ({ request }) => {
    const errors = (count) => ({
      included: true,
      status: 'collected',
      droppedCount: 0,
      items: Array.from({ length: count }, (_, i) => ({ type: 'error', message: `Error ${i}`, source: '', line: 0, column: 0, stack: '', timestamp: null })),
    });
    const atLimit = await postCapture(request, { jsErrors: errors(100) });
    expect(atLimit.status()).toBe(201);
    expect((await atLimit.json()).jsErrors.items).toHaveLength(100);
    await expectFieldError(await postCapture(request, { jsErrors: errors(101) }), 'jsErrors.items');
  });

  test('B-05 capture time: a few minutes of clock skew is allowed, the far future is not', async ({ request }) => {
    const inMinutes = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
    expect((await postCapture(request, { capturedAt: inMinutes(4) })).status()).toBe(201);
    await expectFieldError(await postCapture(request, { capturedAt: inMinutes(10) }), 'capturedAt');
    await expectFieldError(await postCapture(request, { capturedAt: 'yesterday-ish' }), 'capturedAt');
  });
});

test.describe('Malformed requests', () => {
  test('N-01 broken JSON is rejected with a clear message', async ({ request }) => {
    const response = await request.post('/api/captures', {
      headers: { 'Content-Type': 'application/json' },
      data: '{"title": "unterminated',
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).error.message).toBe('Invalid JSON in request body.');
  });

  test('N-02 wrong types are rejected, not converted', async ({ request }) => {
    const response = await postCapture(request, { title: 12345, description: ['not', 'text'], page: 'https://shop.example.com' });
    expect(response.status()).toBe(400);
    const fields = (await response.json()).error.details.map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['title', 'description']));
  });

  test('N-03 a JSON array or empty body is not a capture', async ({ request }) => {
    for (const data of [[buildCapture()], {}]) {
      expect((await request.post('/api/captures', { data })).status()).toBe(400);
    }
  });

  test('N-04 whitespace-only required text is treated as empty', async ({ request }) => {
    await expectFieldError(await postCapture(request, { title: ' \t\n ' }), 'title');
    await expectFieldError(await postCapture(request, { description: '     ' }), 'description');
  });

  test('N-05 SQL-like and HTML text is stored as plain text', async ({ request }) => {
    const title = `Robert'); DROP TABLE captures;-- <img src=x onerror=alert(1)>`;
    const created = await postCapture(request, { title });
    expect(created.status()).toBe(201);
    const { id } = await created.json();
    expect((await (await request.get(`/api/captures/${id}`)).json()).title).toBe(title);
    expect((await request.get('/api/captures')).status()).toBe(200); // the table is still there
  });

  test('N-06 path traversal in IDs is refused', async ({ request }) => {
    for (const id of ['..%2F..%2Fetc%2Fpasswd', '..%5C..%5Cwindows', '%00']) {
      const response = await request.get(`/api/captures/${id}/screenshot`);
      expect([400, 404]).toContain(response.status());
      expect(response.headers()['content-type']).toContain('application/json');
    }
  });
});

test.describe('Report boundaries and negative cases', () => {
  async function analyzedCapture(request) {
    const capture = await (await postCapture(request, { title: 'Report limits' })).json();
    expect((await request.post(`/api/captures/${capture.id}/analyze`)).status()).toBe(201);
    return capture;
  }
  const save = (request, id, report, revision = 0) => request.put(`/api/captures/${id}/report`, { data: { revision, report } });
  const valid = (overrides = {}) => ({ title: 'Valid', ...overrides });

  test('R-B01 report text limits: at the limit accepted, one over rejected', async ({ request }) => {
    const { id } = await analyzedCapture(request);
    const cases = [
      ['title', 150, (n) => valid({ title: 'a'.repeat(n) })],
      ['description', 5000, (n) => valid({ description: 'a'.repeat(n) })],
      ['expectedResult', 2000, (n) => valid({ expectedResult: 'a'.repeat(n) })],
      ['reproductionSteps[0]', 500, (n) => valid({ reproductionSteps: ['a'.repeat(n)] })],
      ['observedEvidence[0].fact', 500, (n) => valid({ observedEvidence: [{ fact: 'a'.repeat(n), source: 'reviewer' }] })],
      ['possibleCauses[0].hypothesis', 500, (n) => valid({ possibleCauses: [{ hypothesis: 'a'.repeat(n), confidence: 'low', basedOn: '' }] })],
    ];
    let revision = 0;
    for (const [field, limit, build] of cases) {
      const ok = await save(request, id, build(limit), revision);
      expect(ok.status(), `${field} at ${limit}`).toBe(200);
      revision = (await ok.json()).revision;
      await expectFieldError(await save(request, id, build(limit + 1), revision), field);
    }
  });

  test('R-B02 report list limits: 30 steps / 30 facts / 10 causes accepted, one more rejected', async ({ request }) => {
    const { id } = await analyzedCapture(request);
    const lists = [
      ['reproductionSteps', 30, (n) => Array.from({ length: n }, (_, i) => `Step ${i}`)],
      ['observedEvidence', 30, (n) => Array.from({ length: n }, (_, i) => ({ fact: `Fact ${i}`, source: 'reviewer' }))],
      ['possibleCauses', 10, (n) => Array.from({ length: n }, (_, i) => ({ hypothesis: `Cause ${i}`, confidence: 'low', basedOn: '' }))],
    ];
    let revision = 0;
    for (const [field, limit, build] of lists) {
      const ok = await save(request, id, valid({ [field]: build(limit) }), revision);
      expect(ok.status(), `${field} with ${limit}`).toBe(200);
      revision = (await ok.json()).revision;
      await expectFieldError(await save(request, id, valid({ [field]: build(limit + 1) }), revision), field);
    }
  });

  test('R-N01 invalid revisions are refused', async ({ request }) => {
    const { id } = await analyzedCapture(request);
    for (const revision of ['0', -1, 1.5, null]) {
      await expectFieldError(await save(request, id, valid(), revision), 'revision');
    }
    const approve = await request.post(`/api/captures/${id}/report/approve`, { data: { confirm: true, revision: '0' } });
    expect(approve.status()).toBe(400);
    // Confirm must be the boolean true, not a truthy string.
    const truthy = await request.post(`/api/captures/${id}/report/approve`, { data: { confirm: 'true', revision: 0 } });
    expect((await truthy.json()).error.code).toBe('APPROVAL_NOT_CONFIRMED');
  });

  test('R-N02 the report body must be an object', async ({ request }) => {
    const { id } = await analyzedCapture(request);
    for (const data of [[], { revision: 0, report: 'text' }, { revision: 0, report: [] }]) {
      expect((await request.put(`/api/captures/${id}/report`, { data })).status()).toBe(400);
    }
  });

  test('R-N03 reopening a report that is not approved is refused', async ({ request }) => {
    const { id } = await analyzedCapture(request);
    const response = await request.post(`/api/captures/${id}/report/reopen`, { data: {} });
    expect(response.status()).toBe(409);
    expect((await response.json()).error.code).toBe('REPORT_NOT_APPROVED');
  });

  test('R-N04 exports of unknown, invalid or unanalyzed captures', async ({ request }) => {
    const unanalyzed = await (await postCapture(request, { title: 'No report yet' })).json();
    for (const format of ['json', 'pdf']) {
      expect((await request.get(`/api/captures/00000000-0000-4000-8000-000000000000/report/export.${format}`)).status()).toBe(404);
      expect((await request.get(`/api/captures/not-a-uuid/report/export.${format}`)).status()).toBe(400);
      const none = await request.get(`/api/captures/${unanalyzed.id}/report/export.${format}`);
      expect(none.status()).toBe(404);
      expect((await none.json()).error.code).toBe('REPORT_NOT_FOUND');
    }
    expect((await request.get('/api/captures/not-a-uuid/report/export.xml')).status()).toBe(404);
  });
});
