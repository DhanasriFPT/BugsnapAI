// Helpers for database tests. They talk to the bugsnap_ai_test database,
// using the same connection settings as the backend (backend/.env).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_DATABASE, TEST_STORAGE_DIR } from '../../playwright.config.js';

export const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend');

/** Loads backend modules connected to the TEST database (must run before any other backend import). */
export async function loadBackend() {
  process.env.DB_NAME = TEST_DATABASE;
  const [db, repositories, errors] = await Promise.all([
    import('../../backend/db/pool.js'),
    import('../../backend/repositories/index.js'),
    import('../../backend/utils/errors.js'),
  ]);
  return { ...db, ...repositories, ...errors };
}

/** A capture record as the repository expects it, with a fresh ID. */
export function buildRecord(overrides = {}) {
  const id = crypto.randomUUID();
  return {
    id,
    status: 'draft',
    title: 'Database test capture',
    description: 'Created by tests/db.',
    expectedResult: '',
    actualResult: '',
    page: { url: 'https://example.com/', title: 'Example' },
    capturedAt: new Date().toISOString(),
    environment: { browserName: 'Google Chrome', browserVersion: '157.0.0.0' },
    jsErrors: { included: false, status: 'not-included', note: '', droppedCount: 0, items: [] },
    screenshot: { fileName: `${id}.png`, mimeType: 'image/png', sizeBytes: 68 },
    ...overrides,
  };
}

/**
 * Starts a separate backend process with extra environment variables
 * (e.g. a wrong password) and waits until it answers.
 */
export async function startBackend({ port, env = {} }) {
  let output = '';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: BACKEND_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      DB_NAME: TEST_DATABASE,
      UPLOADS_DIR: path.join(TEST_STORAGE_DIR, `backend-${port}`, 'uploads'),
      DB_CONNECTION_TIMEOUT_MS: '2000',
      ...env,
    },
  });
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));

  const url = `http://localhost:${port}`;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`Backend exited early:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  return {
    url,
    output: () => output,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', resolve);
        child.kill();
      }),
  };
}
