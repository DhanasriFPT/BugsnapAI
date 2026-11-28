// Milestone 9 — Jira authentication (OAuth 2.0 3LO), token storage, refresh and disconnect.
// Runs against the fake Atlassian/Jira server; no real Jira account is used.
import crypto from 'node:crypto';
import { test, expect, request as playwrightRequest } from '@playwright/test';
import { JIRA_DATABASE, JIRA_TEST_ENV } from '../../playwright.config.js';
import { startBackend } from '../db/helpers.js';
import {
  api,
  connectJira,
  expectError,
  FAKE_JIRA_URL,
  FAKE_SITE_URL,
  fakeJira,
  fakeState,
  jiraDb,
  jiraStatus,
  resetJira,
  walkOAuth,
  createApprovedCapture,
  submissionFor,
  submit,
} from './helpers.js';

test.beforeEach(async ({ request }) => {
  await resetJira(request);
});

async function storedConnection() {
  const db = await jiraDb();
  const { rows } = await db.query('SELECT * FROM jira_connections WHERE id = 1');
  return rows[0] || null;
}

test.describe('Jira OAuth 2.0 (3LO) authentication', () => {
  test('J-01: status before connecting: configured, not connected, no secrets', async ({ request }) => {
    const response = await request.get(api('/api/jira/status'));
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ configured: true, status: 'disconnected', connected: false });
    for (const secret of [JIRA_TEST_ENV.JIRA_CLIENT_SECRET, JIRA_TEST_ENV.JIRA_TOKEN_ENCRYPTION_KEY]) expect(text).not.toContain(secret);

    const health = await (await request.get(api('/api/health'))).json();
    expect(health.jira).toEqual({ configured: true });
  });

  test('J-02: Connect redirects to Atlassian with a state and sets an HttpOnly state cookie', async ({ request }) => {
    const response = await request.get(api('/api/jira/oauth/connect'), { maxRedirects: 0 });

    expect(response.status()).toBe(302);
    const location = new URL(response.headers().location);
    expect(`${location.origin}${location.pathname}`).toBe(`${FAKE_JIRA_URL}/authorize`);
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      audience: 'api.atlassian.com',
      client_id: JIRA_TEST_ENV.JIRA_CLIENT_ID,
      redirect_uri: JIRA_TEST_ENV.JIRA_REDIRECT_URI,
      response_type: 'code',
      prompt: 'consent',
    });
    expect(location.searchParams.get('scope').split(' ')).toEqual(
      expect.arrayContaining(['read:jira-work', 'write:jira-work', 'read:jira-user', 'offline_access'])
    );
    const state = location.searchParams.get('state');
    expect(state).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    // The client secret never appears in the browser redirect.
    expect(location.toString()).not.toContain(JIRA_TEST_ENV.JIRA_CLIENT_SECRET);

    const cookie = response.headers()['set-cookie'];
    expect(cookie).toContain(`bugsnap_jira_oauth=${state}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\/api\/jira\/oauth/);

    // Only a hash of the state is stored.
    const db = await jiraDb();
    const { rows } = await db.query('SELECT state_hash FROM jira_oauth_states');
    expect(rows.map((r) => r.state_hash)).not.toContain(state);
    expect(rows.length).toBeGreaterThan(0);
  });

  test('J-03: a successful callback stores an encrypted connection and shows safe account details', async ({ request }) => {
    const { finalUrl } = await walkOAuth(request);

    expect(finalUrl.toString()).toBe(`${JIRA_TEST_ENV.FRONTEND_URL}/settings?jira=connected`);
    const status = await jiraStatus(request);
    expect(status).toMatchObject({
      configured: true,
      status: 'connected',
      connected: true,
      site: { url: FAKE_SITE_URL, name: 'bugsnap-test' },
      account: { displayName: 'Quinn Tester' },
    });
    expect(status.permissions.map((p) => p.scope)).toEqual(['read:jira-work', 'write:jira-work', 'read:jira-user', 'offline_access']);

    // No token, email address or account ID is ever returned.
    const fake = await fakeState(request);
    const statusText = JSON.stringify(status);
    for (const value of [...fake.validAccessTokens, ...fake.validRefreshTokens, 'quinn.tester@example.com', '5b10ac8d82e05b22cc7d4ef5']) {
      expect(statusText).not.toContain(value);
    }

    // Tokens are stored encrypted, never in plain text.
    const row = await storedConnection();
    expect(row.access_token_encrypted).toMatch(/^v1:/);
    expect(row.refresh_token_encrypted).toMatch(/^v1:/);
    const rowText = JSON.stringify(row);
    for (const token of [...fake.validAccessTokens, ...fake.validRefreshTokens]) expect(rowText).not.toContain(token);
  });

  test('J-04: a callback with a wrong state is rejected (CSRF) and nothing is stored', async ({ request }) => {
    const connect = await request.get(api('/api/jira/oauth/connect'), { maxRedirects: 0 });
    const consent = await request.get(connect.headers().location, { maxRedirects: 0 });
    const callbackUrl = new URL(consent.headers().location);
    callbackUrl.searchParams.set('state', 'forged-state-value-from-an-attacker-page-1234567890');

    const callback = await request.get(callbackUrl.toString(), { maxRedirects: 0 });

    expect(new URL(callback.headers().location).search).toBe('?jira=error&reason=state-invalid');
    expect(await storedConnection()).toBeNull();
    expect((await jiraStatus(request)).status).toBe('disconnected');
  });

  test('J-05: the state only works in the browser that started the flow (cookie check)', async ({ request }) => {
    const connect = await request.get(api('/api/jira/oauth/connect'), { maxRedirects: 0 });
    const consent = await request.get(connect.headers().location, { maxRedirects: 0 });

    // A different browser (no state cookie) follows the same callback link.
    const otherBrowser = await playwrightRequest.newContext();
    const callback = await otherBrowser.get(consent.headers().location, { maxRedirects: 0 });
    await otherBrowser.dispose();

    expect(new URL(callback.headers().location).searchParams.get('reason')).toBe('state-invalid');
    expect(await storedConnection()).toBeNull();
  });

  test('J-06a: a state can be used only once (replayed callback)', async ({ request }) => {
    const { callbackUrl } = await walkOAuth(request);
    const state = callbackUrl.searchParams.get('state');

    // Same callback URL again, with the matching cookie: the stored state is gone.
    const browser = await playwrightRequest.newContext({ extraHTTPHeaders: { cookie: `bugsnap_jira_oauth=${state}` } });
    const replay = await browser.get(callbackUrl.toString(), { maxRedirects: 0 });
    await browser.dispose();

    expect(new URL(replay.headers().location).searchParams.get('reason')).toBe('state-invalid');
    // The used state's hash was deleted when it was first used.
    const db = await jiraDb();
    const hash = crypto.createHash('sha256').update(state).digest('hex');
    expect((await db.query('SELECT count(*)::int AS n FROM jira_oauth_states WHERE state_hash = $1', [hash])).rows[0].n).toBe(0);
  });

  test('J-06b: an expired state is refused even with the right cookie', async ({ request }) => {
    const connect = await request.get(api('/api/jira/oauth/connect'), { maxRedirects: 0 });
    const consent = await request.get(connect.headers().location, { maxRedirects: 0 });
    const db = await jiraDb();
    await db.query("UPDATE jira_oauth_states SET expires_at = now() - interval '1 minute'");

    const callback = await request.get(consent.headers().location, { maxRedirects: 0 });

    expect(new URL(callback.headers().location).searchParams.get('reason')).toBe('state-invalid');
    expect(await storedConnection()).toBeNull();
  });

  test('J-07: authentication failure: the user denies access on the consent page', async ({ request }) => {
    await fakeJira(request, '/__config', { consent: 'deny' });

    const { finalUrl } = await walkOAuth(request);

    expect(finalUrl.searchParams.get('jira')).toBe('error');
    expect(finalUrl.searchParams.get('reason')).toBe('access-denied');
    expect((await jiraStatus(request)).status).toBe('disconnected');
  });

  test('J-08: authentication failure: Atlassian rejects the authorization code', async ({ request }) => {
    const connect = await request.get(api('/api/jira/oauth/connect'), { maxRedirects: 0 });
    const consent = await request.get(connect.headers().location, { maxRedirects: 0 });
    const callbackUrl = new URL(consent.headers().location);
    callbackUrl.searchParams.set('code', 'fake-code-that-was-never-issued');

    const callback = await request.get(callbackUrl.toString(), { maxRedirects: 0 });

    expect(new URL(callback.headers().location).searchParams.get('reason')).toBe('code-rejected');
    expect(await storedConnection()).toBeNull();
  });

  test('J-09: returnTo only allows dashboard paths (no open redirect)', async ({ request }) => {
    const evil = await walkOAuth(request, { returnTo: '//evil.example.com/steal' });
    expect(evil.finalUrl.toString()).toBe(`${JIRA_TEST_ENV.FRONTEND_URL}/settings?jira=connected`);

    const capturePath = '/captures/0d36b4cf-5d49-4d55-8196-26d3665d38b5/jira';
    const good = await walkOAuth(request, { returnTo: capturePath });
    expect(good.finalUrl.toString()).toBe(`${JIRA_TEST_ENV.FRONTEND_URL}${capturePath}?jira=connected`);
  });
});

test.describe('Jira tokens: refresh, expiry and revocation', () => {
  test('J-10: an access token about to expire is refreshed first, and the rotated refresh token is stored', async ({ request }) => {
    await fakeJira(request, '/__config', { expiresIn: 30 }); // inside the 60-second safety margin
    await connectJira(request);
    const before = await storedConnection();

    const projects = await request.get(api('/api/jira/projects'));

    expect(projects.status()).toBe(200);
    const fake = await fakeState(request);
    expect(fake.refreshes).toBe(1);
    expect(fake.validRefreshTokens).toHaveLength(1); // the old one was rotated out
    const after = await storedConnection();
    expect(after.refresh_token_encrypted).not.toBe(before.refresh_token_encrypted);
    expect(after.refreshed_at).not.toBeNull();
    // The stored refresh token is the NEW one: a second refresh works.
    await fakeJira(request, '/__expire-access-tokens');
    expect((await request.get(api('/api/jira/projects'))).status()).toBe(200);
    expect((await fakeState(request)).refreshes).toBe(2);
  });

  test('J-11: expired token: a 401 from Jira triggers one refresh and the request is retried', async ({ request }) => {
    await connectJira(request);
    await fakeJira(request, '/__expire-access-tokens');

    const response = await request.get(api('/api/jira/projects'));

    expect(response.status()).toBe(200);
    expect((await response.json()).projects.length).toBeGreaterThan(0);
    expect((await fakeState(request)).refreshes).toBe(1);
    expect((await jiraStatus(request)).status).toBe('connected');
  });

  test('J-12: revoked authorization: refresh is refused → reconnect required, tokens deleted', async ({ request }) => {
    await connectJira(request);
    await fakeJira(request, '/__revoke');

    const response = await request.get(api('/api/jira/projects'));

    await expectError(response, 409, 'JIRA_REAUTH_REQUIRED');
    const status = await jiraStatus(request);
    expect(status).toMatchObject({ status: 'reauth-required', connected: false, reason: 'refresh-token-rejected' });
    const row = await storedConnection();
    expect(row.access_token_encrypted).toBeNull();
    expect(row.refresh_token_encrypted).toBeNull();
    // Reconnecting fixes it.
    await connectJira(request);
    expect((await request.get(api('/api/jira/projects'))).status()).toBe(200);
  });

  test('J-13: tampered stored tokens are not used: reconnect required', async ({ request }) => {
    await connectJira(request);
    const db = await jiraDb();
    const row = await storedConnection();
    const [v, iv, tag, data] = row.access_token_encrypted.split(':');
    await db.query('UPDATE jira_connections SET access_token_encrypted = $1', [[v, iv, tag, `A${data.slice(1)}`].join(':')]);

    await expectError(await request.get(api('/api/jira/projects')), 409, 'JIRA_REAUTH_REQUIRED');
    expect((await jiraStatus(request)).reason).toBe('token-decrypt-failed');
  });

  test('J-14: the database refuses plain-text tokens', async ({ request }) => {
    await connectJira(request);
    const db = await jiraDb();
    const error = await db.query("UPDATE jira_connections SET access_token_encrypted = 'plain-token'").catch((e) => e);
    expect(error.code).toBe('23514'); // check_violation
  });
});

test.describe('Disconnect Jira', () => {
  test('J-15: disconnect needs confirmation, then deletes the tokens', async ({ request }) => {
    await connectJira(request);

    await expectError(await request.post(api('/api/jira/disconnect'), { data: {} }), 400, 'JIRA_NOT_CONFIRMED');
    expect((await jiraStatus(request)).status).toBe('connected');

    const response = await request.post(api('/api/jira/disconnect'), { data: { confirm: true } });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'disconnected', connected: false, disconnected: true });
    expect(await storedConnection()).toBeNull();

    await expectError(await request.get(api('/api/jira/projects')), 409, 'JIRA_NOT_CONNECTED');
  });

  test('J-16: other websites cannot disconnect Jira (CORS) and the API refuses form posts', async ({ request }) => {
    await connectJira(request);

    const crossSite = await request.post(api('/api/jira/disconnect'), {
      headers: { Origin: 'https://evil.example.com' },
      data: { confirm: true },
    });
    expect(crossSite.status()).toBe(403);

    const formPost = await request.post(api('/api/jira/disconnect'), { form: { confirm: 'true' } });
    expect(formPost.status()).toBe(400);
    expect((await jiraStatus(request)).status).toBe('connected');
  });
});

test.describe('Secrets stay out of logs and responses', () => {
  test('J-17: the backend log never contains tokens, the client secret or the encryption key', async ({ request }) => {
    test.setTimeout(60_000);
    // A separate backend whose output we can read, using the same fake Jira.
    const port = 5111; // 5102-5106 are used by tests/db
    const backend = await startBackend({
      port,
      env: { ...JIRA_TEST_ENV, PORT: String(port), DB_NAME: JIRA_DATABASE, JIRA_REDIRECT_URI: `http://localhost:${port}/api/jira/oauth/callback` },
    });
    try {
      const B = backend.url;
      const ctx = await playwrightRequest.newContext();
      // Connect through this backend.
      const connect = await ctx.get(`${B}/api/jira/oauth/connect`, { maxRedirects: 0 });
      const consent = await ctx.get(connect.headers().location, { maxRedirects: 0 });
      const callback = await ctx.get(consent.headers().location, { maxRedirects: 0 });
      expect(new URL(callback.headers().location).searchParams.get('jira')).toBe('connected');

      // Refresh after a 401, a Jira error, and a full submission with a screenshot.
      await fakeJira(request, '/__expire-access-tokens');
      expect((await ctx.get(`${B}/api/jira/projects`)).status()).toBe(200);
      await fakeJira(request, '/__fail', { path: 'project/search', status: 500 });
      expect((await ctx.get(`${B}/api/jira/projects`)).status()).toBe(502);
      const { id } = await createApprovedCapture(ctx, { capture: { title: 'Log check' }, base: B });
      const body = await submissionFor(ctx, id, {}, B);
      expect((await submit(ctx, id, body, B)).status()).toBe(201);
      await fakeJira(request, '/__revoke');
      expect((await ctx.get(`${B}/api/jira/projects`)).status()).toBe(409);
      await ctx.dispose();

      const log = backend.output();
      const fake = await fakeState(request);
      expect(fake.requests.filter((r) => r.path === '/oauth/token').length).toBeGreaterThan(1);
      expect(log).toContain('Jira connected');
      expect(log).toContain('Jira authorization is no longer valid');
      for (const secret of [JIRA_TEST_ENV.JIRA_CLIENT_SECRET, JIRA_TEST_ENV.JIRA_TOKEN_ENCRYPTION_KEY, 'fake-access-', 'fake-refresh-', 'fake-code-', 'Bearer ']) {
        expect(log, `log contains ${secret}`).not.toContain(secret);
      }
    } finally {
      await backend.stop();
    }
  });
});
