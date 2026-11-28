// Runs once before all tests.
// The test databases are emptied by "npm run db:reset-test" when each test
// backend starts (see playwright.config.js); this removes leftover test files.
import fs from 'node:fs';
import path from 'node:path';
import { TEST_STORAGE_DIR } from '../playwright.config.js';

export default function globalSetup() {
  // Only temporary folders used by the db tests; the test servers' upload
  // folders are emptied by db:reset-test together with their databases.
  fs.rmSync(path.join(TEST_STORAGE_DIR, 'import'), { recursive: true, force: true });
}
