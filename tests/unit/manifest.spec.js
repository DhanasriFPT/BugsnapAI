import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { EXTENSION_SOURCE, readSourceManifest } from '../e2e/fixtures/extension.js';

const EXPECTED_VERSION = '1.2.0'; // Milestone 3
const manifest = readSourceManifest();

test.describe('Extension manifest', () => {
  test('is a valid Manifest V3 for BugSnap AI', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('BugSnap AI');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test(`version is ${EXPECTED_VERSION}`, () => {
    expect(manifest.version).toBe(EXPECTED_VERSION);
  });

  test('requests only the permissions it needs', () => {
    // activeTab: screenshot + tab info after a toolbar click; storage: hand screenshot to the form.
    expect(manifest.permissions).toEqual(['activeTab', 'storage']);
    expect(manifest.host_permissions).toBeUndefined();
  });

  test('error collection runs only on websites, top frame, from page start', () => {
    expect(manifest.content_scripts).toHaveLength(2);
    for (const script of manifest.content_scripts) {
      expect(script.matches).toEqual(['http://*/*', 'https://*/*']);
      expect(script.run_at).toBe('document_start');
      expect(script.all_frames).toBe(false);
    }
    const collector = manifest.content_scripts.find((s) => s.js.includes('content/error-collector.js'));
    expect(collector.world).toBe('MAIN');
  });

  test('every referenced file exists', () => {
    const referencedFiles = [
      manifest.action.default_popup,
      manifest.background.service_worker,
      ...Object.values(manifest.icons),
      ...Object.values(manifest.action.default_icon),
      ...manifest.content_scripts.flatMap((s) => s.js),
      'capture/capture.html', // opened with chrome.runtime.getURL
    ];

    for (const file of referencedFiles) {
      expect(fs.existsSync(path.join(EXTENSION_SOURCE, file)), `${file} should exist`).toBe(true);
    }
  });
});
