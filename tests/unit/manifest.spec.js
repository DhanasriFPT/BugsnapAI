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
    // tabCapture + offscreen: Instant Replay (recording starts only after the user clicks
    // Enable Instant Replay in the popup; the video is recorded in an offscreen document).
    expect(manifest.permissions).toEqual(['activeTab', 'storage', 'tabCapture', 'offscreen']);
    expect(manifest.permissions).not.toContain('tabs');
    expect(manifest.host_permissions).toBeUndefined();
  });

  test('content scripts run only on websites, top frame, from page start', () => {
    expect(manifest.content_scripts).toHaveLength(3);
    for (const script of manifest.content_scripts) {
      expect(script.matches).toEqual(['http://*/*', 'https://*/*']);
      expect(script.run_at).toBe('document_start');
      expect(script.all_frames).toBe(false);
    }
    const collector = manifest.content_scripts.find((s) => s.js.includes('content/error-collector.js'));
    expect(collector.world).toBe('MAIN');
    // The Instant Replay guard only reports the page URL (excluded domains); it is idle
    // unless recording is on.
    const guard = manifest.content_scripts.find((s) => s.js.includes('content/replay-guard.js'));
    expect(guard).toBeTruthy();
    expect(guard.world).toBeUndefined();
  });

  test('declares the offscreen recorder page', () => {
    expect(fs.existsSync(path.join(EXTENSION_SOURCE, 'offscreen/recorder.html'))).toBe(true);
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
