// Captures the accessibility tree (roles, names, labels) of pages of the QA instance, so the AI can
// pick real element names for its step plans instead of guessing selectors.
//
//   node inspectPages.mjs <baseUrl> <path> [path...]   → JSON on stdout: [{ path, snapshot | error }]
//
// Runs as a separate, supervised program with a time limit. Only reads pages; clicks nothing.
import { chromium } from '@playwright/test';

const MAX_SNAPSHOT = 8000;
const [baseUrl, ...paths] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  const page = await browser.newPage({ baseURL: baseUrl });
  for (const path of paths) {
    try {
      await page.goto(path, { waitUntil: 'networkidle', timeout: 15_000 });
      const snapshot = await page.locator('body').ariaSnapshot({ timeout: 5000 });
      results.push({ path, snapshot: snapshot.length > MAX_SNAPSHOT ? `${snapshot.slice(0, MAX_SNAPSHOT)}\n… (truncated)` : snapshot });
    } catch (error) {
      results.push({ path, error: error.message.split('\n')[0].slice(0, 300) });
    }
  }
} finally {
  await browser.close();
}
process.stdout.write(`\n@@PAGES@@${JSON.stringify(results)}\n`);
