// Migrating Milestone 3-4 JSON captures into PostgreSQL (npm run db:import-files).
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { BACKEND_DIR, loadBackend } from './helpers.js';
import { PNG_BASE64 } from '../helpers/captureData.js';
import { TEST_DATABASE, TEST_STORAGE_DIR } from '../../playwright.config.js';

const ROOT = path.join(TEST_STORAGE_DIR, 'import');
const DATA_DIR = path.join(ROOT, 'data');
const UPLOADS_DIR = path.join(ROOT, 'uploads');
const capturesDir = path.join(DATA_DIR, 'captures');
const screenshotsDir = path.join(UPLOADS_DIR, 'screenshots');

let backend;
const validId = crypto.randomUUID();

function runImport() {
  const result = spawnSync(process.execPath, ['scripts/importFileCaptures.js'], {
    cwd: BACKEND_DIR,
    encoding: 'utf8',
    env: { ...process.env, DB_NAME: TEST_DATABASE, DATA_DIR, UPLOADS_DIR },
  });
  return { exitCode: result.status, output: result.stdout + result.stderr };
}

function writeCapture(fileName, content) {
  fs.writeFileSync(path.join(capturesDir, fileName), typeof content === 'string' ? content : JSON.stringify(content));
}

// A capture file in the Milestone 3-4 format.
function legacyCapture(id, overrides = {}) {
  return {
    id,
    status: 'analyzed',
    title: 'Imported capture',
    description: 'Saved before PostgreSQL existed.',
    expectedResult: 'Works',
    actualResult: 'Broken',
    page: { url: 'https://legacy.example.com/', title: 'Legacy' },
    capturedAt: '2026-11-01T10:00:00.000Z',
    environment: { browserName: 'Google Chrome', browserVersion: '157.0.0.0' },
    jsErrors: { included: true, status: 'collected', note: '', droppedCount: 0, items: [{ type: 'error', message: 'Old error' }] },
    screenshot: { fileName: `${id}.png`, mimeType: 'image/png', sizeBytes: 68 },
    createdAt: '2026-11-01T10:05:00.000Z',
    ...overrides,
  };
}

test.beforeAll(async () => {
  backend = await loadBackend();
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(capturesDir, { recursive: true });
  fs.mkdirSync(screenshotsDir, { recursive: true });

  // 1 valid capture with its screenshot …
  writeCapture(`${validId}.json`, legacyCapture(validId));
  fs.writeFileSync(path.join(screenshotsDir, `${validId}.png`), Buffer.from(PNG_BASE64, 'base64'));
  // … and 3 broken ones.
  writeCapture('broken.json', '{ not json');
  const missingId = crypto.randomUUID();
  writeCapture(`${missingId}.json`, legacyCapture(missingId)); // screenshot file does not exist
  const evilId = crypto.randomUUID();
  writeCapture(`${evilId}.json`, legacyCapture(evilId, { screenshot: { fileName: '../../evil.png', mimeType: 'image/png', sizeBytes: 1 } }));
});

test.afterAll(async () => {
  await backend.query('DELETE FROM captures WHERE id = $1', [validId]);
  // The pool is shared by all db test files in this worker; it closes when the worker exits.
});

test.describe('Import of file-based captures', () => {
  test.describe.configure({ mode: 'serial' });

  test('DB-11: imports valid captures and reports the broken ones', async () => {
    const { exitCode, output } = runImport();

    expect(output).toContain(`IMPORTED ${validId}`);
    expect(output).toContain('FAILED   broken.json: not valid JSON');
    expect(output).toMatch(/FAILED .*: screenshot file missing or unsafe/);
    expect(output).toContain('Done: 1 imported, 0 skipped, 3 failed.');
    expect(exitCode).toBe(1); // failures are signalled
    // Bug content is never printed.
    expect(output).not.toContain('Saved before PostgreSQL existed.');
  });

  test('DB-12: imported data, status, timestamps and screenshot reference are preserved', async () => {
    const record = await backend.captureRepository.findById(validId);

    expect(record).toMatchObject({
      id: validId,
      status: 'analyzed',
      title: 'Imported capture',
      expectedResult: 'Works',
      page: { url: 'https://legacy.example.com/', title: 'Legacy' },
      capturedAt: '2026-11-01T10:00:00.000Z',
      createdAt: '2026-11-01T10:05:00.000Z',
      screenshot: { fileName: `${validId}.png`, mimeType: 'image/png', sizeBytes: 68 },
    });
    expect(record.jsErrors.items).toHaveLength(1);
    // The screenshot file was not moved or changed, and the JSON file is still there.
    expect(fs.readFileSync(path.join(screenshotsDir, `${validId}.png`)).toString('base64')).toBe(PNG_BASE64);
    expect(fs.existsSync(path.join(capturesDir, `${validId}.json`))).toBe(true);
  });

  test('DB-13: running the import again does not create duplicates', async () => {
    const { output } = runImport();

    expect(output).toContain(`SKIPPED  ${validId}: already in the database`);
    expect(output).toContain('Done: 0 imported, 1 skipped, 3 failed.');
    const { rows } = await backend.query('SELECT count(*)::int AS n FROM captures WHERE id = $1', [validId]);
    expect(rows[0].n).toBe(1);
  });
});
