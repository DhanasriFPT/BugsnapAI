import { test, expect } from '@playwright/test';

test.describe('Backend API', () => {
  test('M1-03: GET /api/health responds successfully', async ({ request }) => {
    const response = await request.get('/api/health');

    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/json');

    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('bugsnap-ai-backend');
    expect(body.database.status).toBe('connected');
    expect(typeof body.database.latencyMs).toBe('number');
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  test('unknown route returns a JSON 404 error', async ({ request }) => {
    const response = await request.get('/api/does-not-exist');

    expect(response.status()).toBe(404);
    const body = await response.json();
    expect(body.error.message).toContain('Route not found');
  });

  test('CORS allows the local frontend origin', async ({ request }) => {
    const response = await request.get('/api/health', {
      headers: { Origin: 'http://localhost:5180' },
    });

    expect(response.status()).toBe(200);
    expect(response.headers()['access-control-allow-origin']).toBe('http://localhost:5180');
  });
});

test('CORS lets the dashboard read Retry-After, Location and Content-Disposition headers', async ({ request }) => {
  const response = await request.get('/api/health', { headers: { Origin: 'http://localhost:5180' } });
  expect(response.headers()['access-control-expose-headers']).toBe('Retry-After,Location,Content-Disposition');
});

test('M8-SEC-01: responses do not advertise the server framework', async ({ request }) => {
  for (const path of ['/api/health', '/api/captures', '/api/does-not-exist']) {
    const response = await request.get(path);
    expect(response.headers()['x-powered-by'], path).toBeUndefined();
  }
});
