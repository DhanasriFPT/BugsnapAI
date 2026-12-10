// Shared Playwright fixtures for testing the Chrome extension.
//
// Why a modified COPY of the extension?
// The real manifest relies on "activeTab", which Chrome grants when a person
// clicks the toolbar icon. Playwright cannot click Chrome's toolbar, so by default
// tests load a temporary copy that simulates that grant:
//   - "tabs" permission       → the popup can read the active tab's title/URL
//   - "<all_urls>" host access → chrome.tabs.captureVisibleTab is allowed
// The extension code under test is identical; only the copy's manifest
// (and optionally shared/config.js) differ.
//
// Options (set per describe block with test.use):
//   extensionPermissions     - permissions for the copy (default: real ones + "tabs")
//   extensionHostPermissions - host_permissions for the copy (default: ["<all_urls>"])
//   includeContentScripts    - keep the error-collecting content scripts (default: true)
//   dashboardUrl / apiBaseUrl - override values in shared/config.js
//                               (apiBaseUrl defaults to the test-only backend)
//   allowTabCapture          - Instant Replay tests: let the copy use chrome.tabCapture without a
//                               toolbar click. The copy gets a fixed manifest "key" (so its ID is
//                               known before launch) and Chromium is started with
//                               --allowlisted-extension-id=<that ID>. Recording itself is real.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, chromium } from '@playwright/test';
import { TEST_BACKEND_URL, TEST_FRONTEND_URL } from '../../../playwright.config.js';

export const EXTENSION_SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../chrome-extension'
);

export function readSourceManifest() {
  return JSON.parse(fs.readFileSync(path.join(EXTENSION_SOURCE, 'manifest.json'), 'utf8'));
}

// One RSA key per test run; the extension ID is derived from it the way Chrome does
// (SHA-256 of the public key, first 32 hex digits mapped to the letters a-p).
let tabCaptureKey = null;
function getTabCaptureKey() {
  if (!tabCaptureKey) {
    const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
    const id = [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
    tabCaptureKey = { key: der.toString('base64'), id };
  }
  return tabCaptureKey;
}

function createTestExtensionCopy(options) {
  const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugsnap-ext-'));
  fs.cpSync(EXTENSION_SOURCE, copyDir, { recursive: true });

  const manifestPath = path.join(copyDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.permissions = options.permissions ?? [...new Set([...(manifest.permissions || []), 'tabs'])];
  manifest.host_permissions = options.hostPermissions;
  if (!options.includeContentScripts) delete manifest.content_scripts;
  if (options.allowTabCapture) manifest.key = getTabCaptureKey().key;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  if (options.dashboardUrl || options.apiBaseUrl) {
    const configPath = path.join(copyDir, 'shared', 'config.js');
    let config = fs.readFileSync(configPath, 'utf8');
    if (options.dashboardUrl) {
      config = config.replace(/DASHBOARD_URL = '[^']*'/, `DASHBOARD_URL = '${options.dashboardUrl}'`);
    }
    if (options.apiBaseUrl) {
      config = config.replace(/API_BASE_URL = '[^']*'/, `API_BASE_URL = '${options.apiBaseUrl}'`);
    }
    fs.writeFileSync(configPath, config);
  }

  return copyDir;
}

export const test = base.extend({
  extensionPermissions: [null, { option: true }],
  extensionHostPermissions: [['<all_urls>'], { option: true }],
  includeContentScripts: [true, { option: true }],
  allowTabCapture: [false, { option: true }],
  // The extension copy opens the test dashboard, not your dev dashboard.
  dashboardUrl: [`${TEST_FRONTEND_URL}/`, { option: true }],
  // The extension copy always talks to the test-only backend.
  apiBaseUrl: [TEST_BACKEND_URL, { option: true }],

  context: async (
    { extensionPermissions, extensionHostPermissions, includeContentScripts, dashboardUrl, apiBaseUrl, allowTabCapture },
    use
  ) => {
    const extensionDir = createTestExtensionCopy({
      permissions: extensionPermissions,
      hostPermissions: extensionHostPermissions,
      includeContentScripts,
      dashboardUrl,
      apiBaseUrl,
      allowTabCapture,
    });
    const args = [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`];
    if (allowTabCapture) args.push(`--allowlisted-extension-id=${getTabCaptureKey().id}`);
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      viewport: { width: 1280, height: 800 },
      args,
    });
    await use(context);
    await context.close();
    fs.rmSync(extensionDir, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    // The ID is the host of the service worker URL: chrome-extension://<id>/background.js
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) serviceWorker = await context.waitForEvent('serviceworker');
    await use(new URL(serviceWorker.url()).host);
  },

  // Opens the popup as if it was launched while `targetPage` was the active tab.
  // Without a target, the popup's own tab is the active tab (a restricted page).
  openPopup: async ({ context, extensionId }, use) => {
    await use(async (targetPage) => {
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);

      if (targetPage) {
        // Find the target tab by its position. (Matching by URL is not possible
        // in tests that remove the extension's tab permissions.)
        // Tab order in the window matches the order pages were opened.
        const targetIndex = context.pages().indexOf(targetPage);

        const found = await popup.evaluate(async (index) => {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          const target = tabs.find((tab) => tab.index === index);
          if (!target) return false;
          await chrome.tabs.update(target.id, { active: true });
          return true;
        }, targetIndex);
        if (!found) throw new Error(`openPopup: no browser tab at index ${targetIndex}`);
        // Reload so the popup detects the (now active) target tab.
        await popup.reload();
      }

      return popup;
    });
  },

  // Opens `url`, clicks Capture Bug in the popup and returns the capture form page.
  captureFrom: async ({ context, openPopup }, use) => {
    await use(async (url) => {
      const site = await context.newPage();
      await site.goto(url);
      const popup = await openPopup(site);

      const [capturePage] = await Promise.all([
        context.waitForEvent('page'),
        popup.getByRole('button', { name: 'Capture Bug' }).click(),
      ]);
      await capturePage.waitForLoadState();
      return { site, popup, capturePage };
    });
  },
});

export { expect };
