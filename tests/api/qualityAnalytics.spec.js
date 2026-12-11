// Quality Analytics API on the test backend (5100): endpoints, validation, bug module and
// reproduction attempts, and exports. Bugs are created through the real API on a made-up website
// host per test, and every request filters on that host, so the numbers are exact.
import crypto from 'node:crypto';
import { test, expect } from '@playwright/test';
import { buildCapture } from '../helpers/captureData.js';
import { readPdf } from '../helpers/pdfText.js';

const host = (label) => `${label}-${crypto.randomUUID().slice(0, 8)}.analytics-api.test`;

async function createBug(request, project, overrides = {}) {
  const response = await request.post('/api/captures', { data: buildCapture({ page: { url: `https://${project}/checkout`, title: 'Checkout' }, ...overrides }) });
  expect(response.status()).toBe(201);
  return response.json();
}

const today = () => new Date().toISOString().slice(0, 10);
// The whole of "today" in UTC, for this project only.
const query = (project, extra = {}) => new URLSearchParams({ range: '7d', tz: 'UTC', project, ...extra }).toString();

test.describe('Quality Analytics API', () => {
  test('QA-AN-01: GET /api/analytics/quality returns every section, never cached', async ({ request }) => {
    const project = host('shape');
    await createBug(request, project);
    const response = await request.get(`/api/analytics/quality?${query(project)}`);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    const body = await response.json();
    for (const key of ['generatedAt', 'timezone', 'period', 'filters', 'summary', 'byModule', 'bySeverity', 'byStatus', 'weekly', 'reproduction', 'insights', 'options', 'definitions']) {
      expect(body).toHaveProperty(key);
    }
    expect(body.summary).toMatchObject({ totalBugs: 1, openBugs: 1, newThisWeek: 1, reproductionSuccessRate: null });
    expect(body.byModule).toEqual([{ module: null, value: '__none__', label: 'Unassigned', count: 1, percent: 100 }]);
    expect(body.period).toMatchObject({ range: '7d', to: today() });
    expect(body.weekly.at(-1).created).toBeGreaterThanOrEqual(1);
  });

  test('QA-AN-02: invalid filters are rejected with 400 and the field names', async ({ request }) => {
    const cases = [
      [{ range: 'forever' }, 'range'],
      [{ range: 'custom', from: '2026-05-10', to: '2026-05-01' }, 'to'],
      [{ range: 'custom', from: 'yesterday', to: '2026-05-01' }, 'from'],
      [{ tz: 'Not/AZone' }, 'tz'],
      [{ severity: 'blocker' }, 'severity'],
      [{ status: 'closed' }, 'status'],
      [{ method: 'robot' }, 'method'],
    ];
    for (const [params, field] of cases) {
      const response = await request.get(`/api/analytics/quality?${new URLSearchParams(params)}`);
      expect(response.status(), JSON.stringify(params)).toBe(400);
      const body = await response.json();
      expect(body.error.code).toBe('VALIDATION_FAILED');
      expect(body.error.details.map((d) => d.field)).toContain(field);
    }
  });

  test('QA-AN-03: a module set on a bug appears in the module chart, the list and the module picker', async ({ request }) => {
    const project = host('module');
    const a = await createBug(request, project);
    const b = await createBug(request, project);
    const put = await request.put(`/api/captures/${a.id}`, { data: { module: '  Payments  ' } });
    expect(put.status()).toBe(200);
    expect((await put.json()).module).toBe('Payments');

    const body = await (await request.get(`/api/analytics/quality?${query(project)}`)).json();
    expect(body.byModule.map((m) => [m.label, m.count])).toEqual([
      ['Payments', 1],
      ['Unassigned', 1],
    ]);
    const filtered = await (await request.get(`/api/analytics/quality?${query(project, { module: 'Payments' })}`)).json();
    expect(filtered.summary.totalBugs).toBe(1);

    const list = (await (await request.get('/api/captures')).json()).captures;
    expect(list.find((c) => c.id === a.id)).toMatchObject({ module: 'Payments', project });
    expect(list.find((c) => c.id === b.id)).toMatchObject({ module: null, project });
    expect((await (await request.get('/api/analytics/modules')).json()).modules).toContain('Payments');

    // Clearing the module makes it Unassigned again.
    expect((await (await request.put(`/api/captures/${a.id}`, { data: { module: null } })).json()).module).toBeNull();
  });

  test('QA-AN-04: reproduction attempts: record, list, change, delete; the rate follows', async ({ request }) => {
    const project = host('repro');
    const bug = await createBug(request, project);
    const base = `/api/captures/${bug.id}/reproductions`;

    const created = [];
    for (const outcome of ['Reproduced', 'success', 'not reproduced', 'in_progress']) {
      const response = await request.post(base, { data: { outcome, attemptedBy: 'QA' } });
      expect(response.status()).toBe(201);
      created.push(await response.json());
    }
    expect(created.map((a) => a.outcome)).toEqual(['success', 'success', 'failed', 'in_progress']);
    expect((await (await request.get(base)).json()).attempts).toHaveLength(4);

    let body = await (await request.get(`/api/analytics/quality?${query(project)}`)).json();
    expect(body.reproduction).toMatchObject({ successful: 2, failed: 1, completed: 3, inProgress: 1, successRate: 66.7 });

    // The in-progress attempt finishes: it now counts.
    const updated = await request.put(`${base}/${created[3].id}`, { data: { outcome: 'failed' } });
    expect(updated.status()).toBe(200);
    body = await (await request.get(`/api/analytics/quality?${query(project)}`)).json();
    expect(body.reproduction).toMatchObject({ completed: 4, successRate: 50 });

    // A mistaken entry is deleted.
    expect((await request.delete(`${base}/${created[2].id}`)).status()).toBe(204);
    body = await (await request.get(`/api/analytics/quality?${query(project)}`)).json();
    expect(body.reproduction).toMatchObject({ successful: 2, failed: 1, completed: 3, successRate: 66.7 });

    // Deleting the bug deletes its attempts (no orphan attempts in the rate).
    expect((await request.delete(`/api/captures/${bug.id}`)).status()).toBe(204);
    body = await (await request.get(`/api/analytics/quality?${query(project)}`)).json();
    expect(body.reproduction.completed).toBe(0);
    expect(body.reproduction.successRate).toBeNull();
  });

  test('QA-AN-05: reproduction attempt errors: validation, unknown bug or attempt, bad IDs', async ({ request }) => {
    const bug = await createBug(request, host('repro-errors'));
    const base = `/api/captures/${bug.id}/reproductions`;
    const bad = await request.post(base, { data: { outcome: 'not_attempted' } });
    expect(bad.status()).toBe(400);
    expect((await bad.json()).error.details.map((d) => d.field)).toEqual(['outcome']);
    expect((await request.post(base, { data: { outcome: 'success', attemptedAt: '2999-01-01T00:00:00Z' } })).status()).toBe(400);
    expect((await request.post(`/api/captures/${crypto.randomUUID()}/reproductions`, { data: { outcome: 'success' } })).status()).toBe(404);
    expect((await request.get('/api/captures/not-a-uuid/reproductions')).status()).toBe(400);
    expect((await request.put(`${base}/${crypto.randomUUID()}`, { data: { outcome: 'failed' } })).status()).toBe(404);
    expect((await request.delete(`${base}/nope`)).status()).toBe(400);
  });

  test('QA-AN-06: exports carry the same numbers and filters as the dashboard (CSV and PDF)', async ({ request }) => {
    const project = host('export');
    const a = await createBug(request, project);
    await createBug(request, project);
    await request.put(`/api/captures/${a.id}`, { data: { module: '=Formula' } });
    await request.post(`/api/captures/${a.id}/reproductions`, { data: { outcome: 'success' } });

    const q = query(project);
    const json = await (await request.get(`/api/analytics/quality?${q}`)).json();

    const csv = await request.get(`/api/analytics/quality/export.csv?${q}`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()['content-type']).toContain('text/csv');
    expect(csv.headers()['content-disposition']).toMatch(/^attachment; filename="bugsnap-quality-analytics-.+\.csv"$/);
    const text = await csv.text();
    expect(text).toContain(`summary,,total_bugs,${json.summary.totalBugs}\r\n`);
    expect(text).toContain(`filter,,project,${project}\r\n`);
    expect(text).toContain("bugs_by_module,'=Formula,count,1\r\n"); // formula neutralized
    expect(text).toContain('reproduction,attempt_level,success_rate_percent,100\r\n');

    const pdf = await request.get(`/api/analytics/quality/export.pdf?${q}`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    const { flatText } = await readPdf(await pdf.body());
    expect(flatText).toContain('Quality Analytics Report');
    expect(flatText).toContain(`Project: ${project}`);
    expect(flatText).toContain('Bugs by module');
    expect(flatText).toContain('Weekly bug trend');
    expect(flatText).toContain('100% reproduction success rate (attempt level)');
    expect(flatText).toContain('Quality insights');

    // Invalid filters are refused for exports too.
    expect((await request.get('/api/analytics/quality/export.csv?range=custom&from=2026-02-01&to=2026-01-01')).status()).toBe(400);
  });

  test('QA-AN-07: no reproduction data → the PDF says so instead of printing 0% or 100%', async ({ request }) => {
    const project = host('export-empty');
    await createBug(request, project);
    const pdf = await request.get(`/api/analytics/quality/export.pdf?${query(project)}`);
    const { flatText } = await readPdf(await pdf.body());
    expect(flatText).toContain('No reproduction attempts recorded');
  });
});
