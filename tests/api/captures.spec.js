import { test, expect } from '@playwright/test';
import { buildCapture, PNG_BASE64, UUID_PATTERN } from '../helpers/captureData.js';

const validCapture = buildCapture;

function fieldsOf(body) {
  return body.error.details.map((detail) => detail.field);
}

test.describe('Captures API', () => {
  test('A3-01: POST /api/captures saves a capture', async ({ request }) => {
    const response = await request.post('/api/captures', { data: validCapture() });

    expect(response.status()).toBe(201);
    const body = await response.json();
    expect(body.id).toMatch(UUID_PATTERN);
    expect(response.headers()['location']).toBe(`/api/captures/${body.id}`);
    expect(body.title).toBe('Checkout error');
    expect(body.page.url).toBe('https://shop.example.com/checkout');
    expect(body.jsErrors.items).toHaveLength(1);
    expect(body.screenshot).toMatchObject({
      mimeType: 'image/png',
      sizeBytes: Buffer.from(PNG_BASE64, 'base64').length,
      url: `/api/captures/${body.id}/screenshot`,
    });
    expect(Number.isNaN(Date.parse(body.createdAt))).toBe(false);
    // The base64 image is never echoed back.
    expect(JSON.stringify(body)).not.toContain(PNG_BASE64);
  });

  test('A3-02: saved capture and screenshot can be read back', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();

    const getResponse = await request.get(`/api/captures/${created.id}`);
    expect(getResponse.status()).toBe(200);
    expect(await getResponse.json()).toEqual(created);

    const imageResponse = await request.get(`/api/captures/${created.id}/screenshot`);
    expect(imageResponse.status()).toBe(200);
    expect(imageResponse.headers()['content-type']).toBe('image/png');
    expect((await imageResponse.body()).equals(Buffer.from(PNG_BASE64, 'base64'))).toBe(true);
  });

  test('A3-03: every capture gets a unique ID', async ({ request }) => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => request.post('/api/captures', { data: validCapture() }))
    );
    const ids = await Promise.all(responses.map(async (r) => (await r.json()).id));

    expect(new Set(ids).size).toBe(5);
  });

  test('A3-04: missing title is rejected', async ({ request }) => {
    const response = await request.post('/api/captures', { data: validCapture({ title: '  ' }) });

    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(body.error.details).toContainEqual({ field: 'title', message: 'Bug title is required.' });
  });

  test('A3-05: missing description is rejected', async ({ request }) => {
    const data = validCapture();
    delete data.description;
    const response = await request.post('/api/captures', { data });

    expect(response.status()).toBe(400);
    expect(fieldsOf(await response.json())).toEqual(['description']);
  });

  test('A3-06: non-website page URLs are rejected', async ({ request }) => {
    for (const url of ['javascript:alert(1)', 'chrome://settings', 'not a url']) {
      const response = await request.post('/api/captures', {
        data: validCapture({ page: { url, title: 'x' } }),
      });
      expect(response.status(), url).toBe(400);
      expect(fieldsOf(await response.json()), url).toContain('page.url');
    }
  });

  test('A3-07: screenshots that are not real images are rejected', async ({ request }) => {
    const fakePng = `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    for (const screenshot of [undefined, 'hello', fakePng, 'data:image/gif;base64,R0lGODlh']) {
      const response = await request.post('/api/captures', { data: validCapture({ screenshot }) });
      expect(response.status(), String(screenshot)).toBe(400);
      expect(fieldsOf(await response.json())).toContain('screenshot');
    }
  });

  test('A3-08: unknown fields (cookies, passwords, tokens) are never stored', async ({ request }) => {
    const data = validCapture({
      cookies: 'session=abc123',
      password: 'hunter2',
      page: { url: 'https://shop.example.com/', title: 'Shop', formValues: { card: '4111' } },
      environment: { browserName: 'Chrome', authToken: 'secret-token' },
    });
    const body = await (await request.post('/api/captures', { data })).json();
    const stored = JSON.stringify(await (await request.get(`/api/captures/${body.id}`)).json());

    for (const secret of ['abc123', 'hunter2', '4111', 'secret-token', 'cookies', 'password']) {
      expect(stored, secret).not.toContain(secret);
    }
  });

  test('A3-09: JavaScript errors are dropped when not included', async ({ request }) => {
    const data = validCapture();
    data.jsErrors.included = false;
    const body = await (await request.post('/api/captures', { data })).json();

    expect(body.jsErrors).toEqual({ included: false, status: 'not-included', note: '', droppedCount: 0, items: [] });
  });

  test('A3-10: invalid and unknown capture IDs are handled', async ({ request }) => {
    const invalid = await request.get('/api/captures/not-a-valid-id');
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error.message).toBe('Invalid capture ID.');

    const unknownId = '00000000-0000-4000-8000-000000000000';
    const unknown = await request.get(`/api/captures/${unknownId}`);
    expect(unknown.status()).toBe(404);
    expect((await unknown.json()).error.message).toBe(`Capture ${unknownId} was not found.`);
  });

  test('A3-11: oversized requests are rejected with 413', async ({ request }) => {
    const response = await request.post('/api/captures', {
      data: validCapture({ screenshot: `data:image/png;base64,${'A'.repeat(16 * 1024 * 1024)}` }),
    });

    expect(response.status()).toBe(413);
    expect((await response.json()).error.message).toMatch(/too large/);
  });

  test('A3-12: CORS allows the extension and blocks unknown websites', async ({ request }) => {
    const extensionOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const allowed = await request.get('/api/health', { headers: { Origin: extensionOrigin } });
    expect(allowed.headers()['access-control-allow-origin']).toBe(extensionOrigin);

    const blocked = await request.get('/api/health', { headers: { Origin: 'https://evil.example.com' } });
    expect(blocked.status()).toBe(403);
  });
});

test.describe('Captures API: list and delete (Milestone 4)', () => {
  test('A4-01: GET /api/captures lists summaries, newest first', async ({ request }) => {
    const first = await (await request.post('/api/captures', { data: validCapture({ title: 'List test first' }) })).json();
    const second = await (await request.post('/api/captures', { data: validCapture({ title: 'List test second' }) })).json();

    const response = await request.get('/api/captures');
    expect(response.status()).toBe(200);
    const { captures } = await response.json();

    const ids = captures.map((c) => c.id);
    expect(ids).toContain(first.id);
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id)); // newest first

    const summary = captures.find((c) => c.id === second.id);
    expect(summary).toEqual({
      id: second.id,
      title: 'List test second',
      status: 'draft',
      page: { url: 'https://shop.example.com/checkout', title: 'Checkout' },
      browser: 'Google Chrome 157',
      jsErrorCount: 1,
      report: null, // not analyzed yet
      // Quality Analytics grouping keys (same definitions as /api/analytics/quality).
      module: null,
      project: 'shop.example.com',
      capturedAt: second.capturedAt,
      createdAt: second.createdAt,
      screenshotUrl: `/api/captures/${second.id}/screenshot`,
    });
    // Summaries stay small: no descriptions, stack traces or images.
    expect(JSON.stringify(captures)).not.toContain('The checkout page shows an error.');
    expect(JSON.stringify(captures)).not.toContain(PNG_BASE64);
  });

  test('A4-02: new captures start with status "draft"', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();
    expect(created.status).toBe('draft');
  });

  test('A4-03: DELETE removes the capture and its screenshot', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();

    const response = await request.delete(`/api/captures/${created.id}`);
    expect(response.status()).toBe(204);

    expect((await request.get(`/api/captures/${created.id}`)).status()).toBe(404);
    expect((await request.get(`/api/captures/${created.id}/screenshot`)).status()).toBe(404);
    const { captures } = await (await request.get('/api/captures')).json();
    expect(captures.map((c) => c.id)).not.toContain(created.id);
  });

  test('A4-04: DELETE handles invalid and unknown IDs', async ({ request }) => {
    expect((await request.delete('/api/captures/not-a-valid-id')).status()).toBe(400);
    const unknown = await request.delete('/api/captures/00000000-0000-4000-8000-000000000000');
    expect(unknown.status()).toBe(404);
    expect((await unknown.json()).error.message).toMatch(/was not found/);
  });

  test('A4-05: CORS allows DELETE from the dashboard', async ({ request }) => {
    const preflight = await request.fetch('/api/captures/00000000-0000-4000-8000-000000000000', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5180', 'Access-Control-Request-Method': 'DELETE' },
    });
    expect(preflight.status()).toBe(204);
    expect(preflight.headers()['access-control-allow-methods']).toContain('DELETE');
  });
});

test.describe('Captures API: update (Milestone 5)', () => {
  test('A5-01: PUT updates editable fields and updatedAt', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();
    await new Promise((resolve) => setTimeout(resolve, 20)); // make the timestamps differ

    const response = await request.put(`/api/captures/${created.id}`, {
      data: { title: '  Checkout error (edited)  ', actualResult: 'Blank page' },
    });

    expect(response.status()).toBe(200);
    const updated = await response.json();
    expect(updated).toMatchObject({
      id: created.id,
      title: 'Checkout error (edited)', // trimmed
      description: created.description, // untouched
      actualResult: 'Blank page',
      status: 'draft', // unchanged: only the report workflow changes the status
      createdAt: created.createdAt,
      screenshot: created.screenshot,
    });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));

    // The change is stored, and the list shows the new title.
    expect((await (await request.get(`/api/captures/${created.id}`)).json()).title).toBe('Checkout error (edited)');
    const { captures } = await (await request.get('/api/captures')).json();
    expect(captures.find((c) => c.id === created.id).title).toBe('Checkout error (edited)');
  });

  test('A5-02: PUT validates fields', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();
    const put = (data) => request.put(`/api/captures/${created.id}`, { data });

    const blank = await put({ title: '   ', description: '' });
    expect(blank.status()).toBe(400);
    expect((await blank.json()).error.details).toEqual([
      { field: 'title', message: 'Bug title is required.' },
      { field: 'description', message: 'Bug description is required.' },
    ]);

    const tooLong = await put({ title: 'x'.repeat(151) });
    expect((await tooLong.json()).error.details[0].message).toBe('Bug title must be 150 characters or fewer.');

    const empty = await put({});
    expect(empty.status()).toBe(400);
    expect((await empty.json()).error.details[0].message).toMatch(/Send at least one field/);
  });

  test('A5-03: PUT refuses to change evidence or unknown fields', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();

    const response = await request.put(`/api/captures/${created.id}`, {
      data: { title: 'ok', page: { url: 'https://evil.example' }, screenshot: 'x', id: 'abc', cookies: 'a=b' },
    });

    expect(response.status()).toBe(400);
    const messages = (await response.json()).error.details.map((d) => d.message);
    expect(messages).toContain('These fields cannot be changed: id, page, screenshot.');
    expect(messages).toContain('Unknown fields: cookies.');
    // Nothing was changed.
    const stored = await (await request.get(`/api/captures/${created.id}`)).json();
    expect(stored.title).toBe(created.title);
    expect(stored.page.url).toBe(created.page.url);
  });

  test('A5-05: PUT cannot change the status (it follows the report workflow)', async ({ request }) => {
    const created = await (await request.post('/api/captures', { data: validCapture() })).json();

    for (const status of ['approved', 'analyzed', 'draft', 'closed']) {
      const response = await request.put(`/api/captures/${created.id}`, { data: { status } });
      expect(response.status()).toBe(400);
      expect((await response.json()).error.details.map((d) => d.message)).toContain('These fields cannot be changed: status.');
    }
    // Sent together with an allowed field, nothing is saved.
    const mixed = await request.put(`/api/captures/${created.id}`, { data: { title: 'Sneaky approve', status: 'approved' } });
    expect(mixed.status()).toBe(400);

    const stored = await (await request.get(`/api/captures/${created.id}`)).json();
    expect(stored.status).toBe('draft');
    expect(stored.title).toBe(created.title);
  });

  test('A5-06: NUL characters are removed instead of failing with a server error', async ({ request }) => {
    const response = await request.post('/api/captures', {
      data: validCapture({
        title: 'Bad\u0000 byte',
        environment: { browserName: 'Chr\u0000ome' },
        jsErrors: { included: true, status: 'collected', items: [{ type: 'error', message: 'Bad byte \u0000 in payload' }] },
      }),
    });
    expect(response.status()).toBe(201);
    const created = await response.json();
    expect(created.title).toBe('Bad byte');
    expect(created.environment.browserName).toBe('Chrome');
    expect(created.jsErrors.items[0].message).toBe('Bad byte  in payload');

    const updated = await request.put(`/api/captures/${created.id}`, { data: { title: 'Edited\u0000 title' } });
    expect(updated.status()).toBe(200);
    expect((await updated.json()).title).toBe('Edited title');

    // Only NUL characters: the title is blank, so the normal validation message is shown.
    const blank = await request.put(`/api/captures/${created.id}`, { data: { title: '\u0000\u0000' } });
    expect(blank.status()).toBe(400);
    expect((await blank.json()).error.details[0].message).toBe('Bug title is required.');
  });

  test('A5-04: PUT handles invalid and unknown IDs', async ({ request }) => {
    expect((await request.put('/api/captures/not-a-valid-id', { data: { title: 'x' } })).status()).toBe(400);
    const unknown = await request.put('/api/captures/00000000-0000-4000-8000-000000000000', { data: { title: 'x' } });
    expect(unknown.status()).toBe(404);
  });
});
