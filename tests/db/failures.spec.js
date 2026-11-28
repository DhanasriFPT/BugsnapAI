// What happens when the database can't be used: wrong password, server down,
// missing database. Each test starts its own backend process with bad settings.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { startBackend } from './helpers.js';
import { buildCapture } from '../helpers/captureData.js';
import { TEST_STORAGE_DIR } from '../../playwright.config.js';

const UNAVAILABLE = 'The database is unavailable. Please try again later.';
const WRONG_PASSWORD = 'definitely-wrong-password-4821';

// The checks every failure scenario must pass.
async function expectGracefulFailure(server, { logMustContain }) {
  // The API is up and reports the database problem.
  const health = await (await fetch(`${server.url}/api/health`)).json();
  expect(health.status).toBe('degraded');
  expect(health.database).toEqual({ status: 'unavailable' });

  // Every capture endpoint answers 503 with a safe message.
  const responses = await Promise.all([
    fetch(`${server.url}/api/captures`),
    fetch(`${server.url}/api/captures/00000000-0000-4000-8000-000000000000`),
    fetch(`${server.url}/api/captures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildCapture()),
    }),
  ]);
  for (const response of responses) {
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text).error.message).toBe(UNAVAILABLE);
    // Nothing about the setup leaks to the client.
    expect(text).not.toMatch(/password|bugsnap_ai|5432|ECONNREFUSED|28P01|authentication/i);
  }

  // The failed POST must not leave its screenshot behind.
  const uploads = path.join(TEST_STORAGE_DIR, `backend-${new URL(server.url).port}`, 'uploads', 'screenshots');
  const leftovers = fs.existsSync(uploads) ? fs.readdirSync(uploads) : [];
  expect(leftovers).toEqual([]);

  // The server log explains the cause, without secrets.
  const log = server.output();
  expect(log).toContain(logMustContain);
  expect(log).not.toContain(WRONG_PASSWORD);
}

test.describe('Database failures', () => {
  test('DB-08: invalid database credentials', async () => {
    const server = await startBackend({ port: 5102, env: { DB_PASSWORD: WRONG_PASSWORD } });
    try {
      await expectGracefulFailure(server, { logMustContain: '28P01' }); // password authentication failed
    } finally {
      await server.stop();
    }
  });

  test('DB-09: database server unavailable', async () => {
    // Nothing listens on port 5999.
    const server = await startBackend({ port: 5103, env: { DB_PORT: '5999' } });
    try {
      await expectGracefulFailure(server, { logMustContain: 'ECONNREFUSED' });
      expect(server.output()).toContain('Start it with "npm run db:start"');
    } finally {
      await server.stop();
    }
  });

  test('DB-10: database does not exist', async () => {
    const server = await startBackend({ port: 5104, env: { DB_NAME: 'bugsnap_ai_missing_test' } });
    try {
      await expectGracefulFailure(server, { logMustContain: '3D000' }); // invalid_catalog_name
    } finally {
      await server.stop();
    }
  });
});
