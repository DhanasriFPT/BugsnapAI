// Instant Replay end-to-end, with REAL tab recording in Chromium: the popup asks for a tab
// stream, the offscreen document records it with MediaRecorder, Capture Bug attaches the clip,
// the capture page uploads it after the bug is saved, and the dashboard plays it.
//
// What is real and what is not:
//   - Recording, WebM files, IndexedDB hand-over, upload, backend validation, storage and
//     dashboard playback are all real (no mocks).
//   - The one test-only difference: Playwright cannot click Chrome's toolbar icon, so the
//     activeTab grant tabCapture needs is replaced by --allowlisted-extension-id (see the
//     allowTabCapture fixture option). The permission-denied test runs WITHOUT it.
// Durations are set to 15 s to keep the run short; the buffer logic for 30/60 s is unit-tested.
import { test, expect } from './fixtures/extension.js';
import { TEST_BACKEND_URL, WORKFLOW_FRONTEND_URL } from '../../playwright.config.js';
// The workflow dashboard (5175, a production build) is the one wired to the test backend (5100).
import { inspectWebm } from '../../backend/utils/webm.js';

const SITE_URL = 'http://127.0.0.1:5500/';
const OTHER_HOST_URL = 'http://localhost:5500/';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test.describe.configure({ mode: 'serial' });

// --- helpers -------------------------------------------------------------------------------

async function replayState(popup) {
  return popup.evaluate(async () => (await chrome.storage.session.get('instantReplayState')).instantReplayState || { status: 'off' });
}

async function clipCount(popup) {
  return popup.evaluate(async () => (await import('/shared/replay/clipStore.js')).countClips());
}

async function offscreenOpen(popup) {
  return popup.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0);
}

/** Stops recording from any extension page (the popup closes itself after Capture Bug). */
async function stopReplay(extensionPage) {
  await extensionPage.evaluate(() => chrome.runtime.sendMessage({ target: 'background', type: 'replay:stop' }));
}

async function setDuration(popup, seconds, excluded = '') {
  await popup.getByRole('button', { name: 'Options' }).click();
  await popup.locator('#replay-duration').selectOption(String(seconds));
  await popup.locator('#replay-excluded').fill(excluded);
  await popup.getByRole('button', { name: 'Save options' }).click();
  await expect(popup.locator('#replay-message')).toContainText('saved', { ignoreCase: true });
}

/** Opens the site and the popup, sets the duration and enables Instant Replay. */
async function startReplay({ context, openPopup }, { seconds = 15, url = SITE_URL, excluded = '' } = {}) {
  const site = await context.newPage();
  await site.goto(url);
  const popup = await openPopup(site);
  await setDuration(popup, seconds, excluded);
  await popup.getByRole('button', { name: 'Enable Instant Replay' }).click();
  await expect(popup.locator('#replay-status')).toHaveText('Recording', { timeout: 15_000 });
  return { site, popup };
}

/** Clicks Capture Bug in the popup and returns the capture form. */
async function captureBug(context, popup) {
  const [capturePage] = await Promise.all([
    context.waitForEvent('page', { timeout: 45_000 }),
    popup.getByRole('button', { name: 'Capture Bug' }).click(),
  ]);
  await capturePage.waitForLoadState();
  await expect(capturePage.getByRole('heading', { level: 1, name: 'Report Bug' })).toBeVisible();
  return capturePage;
}

async function fillAndSave(capturePage, title) {
  await capturePage.getByLabel('Bug title').fill(title);
  await capturePage.getByLabel('Description').fill('Recorded with Instant Replay in an automated test.');
  await capturePage.getByRole('button', { name: 'Capture and Save' }).click();
  const id = capturePage.locator('#evidence-id');
  await expect(id).toHaveText(UUID_PATTERN, { timeout: 20_000 });
  return (await id.textContent()).trim();
}

/** Real playback check in the page: the clip loads and reports a finite duration. */
async function previewDuration(capturePage) {
  // Chrome defers loading media in background tabs; the tester sees this page in front.
  await capturePage.bringToFront();
  const video = capturePage.locator('#recording-preview');
  await expect(video).toBeVisible();
  return video.evaluate(
    (element) =>
      new Promise((resolve, reject) => {
        const done = () => resolve(element.duration);
        setTimeout(() => reject(new Error(`video metadata not loaded (readyState ${element.readyState})`)), 15_000);
        element.addEventListener('loadedmetadata', done, { once: true });
        element.addEventListener('error', () => reject(new Error('video error')), { once: true });
        if (element.readyState >= 1) done();
      })
  );
}

async function downloadRecording(request, captureId) {
  const response = await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording/video`);
  expect(response.status()).toBe(200);
  return response.body();
}

// --- tests with real tab capture --------------------------------------------------------------

test.describe('Instant Replay (real tab recording)', () => {
  test.use({ allowTabCapture: true });
  test.setTimeout(150_000);

  test('IR-01/02/03: enable, pause, resume and stop recording', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(SITE_URL);
    const popup = await openPopup(site);
    await setDuration(popup, 15);
    // Off: the "active" line must not be visible.
    await expect(popup.locator('#replay-status')).toHaveText('Off');
    await expect(popup.locator('#replay-active')).toBeHidden();
    await popup.getByRole('button', { name: 'Enable Instant Replay' }).click();
    await expect(popup.locator('#replay-status')).toHaveText('Recording', { timeout: 15_000 });

    await expect(popup.locator('#replay-active')).toBeVisible();
    await expect(popup.locator('#replay-active-text')).toHaveText('Instant Replay Active - Last 15 Seconds');
    await expect(popup.locator('#replay-tab-title')).toContainText('BugSnap AI Test Pages');
    // The buffer really fills (stats come from the offscreen recorder).
    await expect(popup.locator('#replay-tab-title')).toContainText(/[3-9] s buffered/, { timeout: 15_000 });
    expect(await popup.evaluate(() => chrome.action.getBadgeText({}))).toBe('REC');
    expect(await offscreenOpen(popup)).toBe(true);
    const state = await replayState(popup);
    expect(state).toMatchObject({ status: 'recording', durationSeconds: 15 });

    await popup.getByRole('button', { name: 'Pause Recording' }).click();
    await expect(popup.locator('#replay-status')).toHaveText('Paused');
    await expect(popup.locator('#replay-active')).toBeHidden();
    await expect(popup.getByRole('button', { name: 'Resume Recording' })).toBeVisible();

    await popup.getByRole('button', { name: 'Resume Recording' }).click();
    await expect(popup.locator('#replay-status')).toHaveText('Recording');

    await popup.getByRole('button', { name: 'Stop Recording' }).click();
    await expect(popup.locator('#replay-status')).toHaveText('Stopped');
    await expect(popup.locator('#replay-message')).toContainText('buffered video was deleted');
    await expect(popup.locator('#replay-active')).toBeHidden();
    await expect.poll(() => offscreenOpen(popup)).toBe(false);
    expect(await popup.evaluate(() => chrome.action.getBadgeText({}))).toBe('');
    await expect(popup.getByRole('button', { name: 'Enable Instant Replay' })).toBeVisible();
  });

  test('IR-04/06/07/08/09: capture before the duration is reached → real video attached, uploaded and playable in the dashboard', async ({
    context,
    openPopup,
    request,
  }) => {
    const { popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(5_000);

    const capturePage = await captureBug(context, popup);
    await expect(capturePage.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });
    await expect(capturePage.locator('#recording-summary')).toContainText('had not yet recorded 15 s');
    const preview = await previewDuration(capturePage);
    expect(preview).toBeGreaterThan(3);
    expect(preview).toBeLessThan(15);
    // The screenshot is still captured as before.
    await expect(capturePage.locator('#screenshot-preview')).toHaveAttribute('src', /^data:image\/png;base64,/);

    const captureId = await fillAndSave(capturePage, 'Instant Replay short clip');
    await expect(capturePage.locator('#ev-recording-status')).toHaveText(/^Recording saved successfully \(\d+ s of video\)\.$/, { timeout: 30_000 });

    // The backend has a valid, real WebM for THIS bug.
    const meta = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording`)).json();
    expect(meta).toMatchObject({ captureId, mimeType: 'video/webm', processingStatus: 'ready' });
    expect(meta.durationMs).toBeGreaterThan(3_000);
    expect(meta.durationMs).toBeLessThan(15_000);
    const file = await downloadRecording(request, captureId);
    const media = inspectWebm(file);
    expect(media.ok).toBe(true);
    expect(media.durationMs).toBe(meta.durationMs); // the extension wrote the duration into the file
    expect(['V_VP8', 'V_VP9', 'V_AV1']).toContain(media.codec);

    // The clip was handed over and then deleted from the browser.
    // (The popup closed itself after Capture Bug, as always; the capture page is an extension page too.)
    expect(await clipCount(capturePage)).toBe(0);
    // Recording goes on after the capture.
    expect((await replayState(capturePage)).status).toBe('recording');

    // Dashboard playback (TEST 07/08).
    const dashboard = await context.newPage();
    await dashboard.goto(`${WORKFLOW_FRONTEND_URL}/captures/${captureId}`);
    const section = dashboard.getByTestId('screen-recording');
    await expect(section.getByRole('heading', { name: 'Screen Recording' })).toBeVisible();
    const video = section.getByTestId('recording-video');
    await expect(section.getByRole('button', { name: '+5 s' })).toBeEnabled({ timeout: 15_000 });
    const played = await video.evaluate(async (element) => {
      element.muted = true;
      await element.play();
      await new Promise((resolve) => setTimeout(resolve, 1200));
      element.pause();
      return { time: element.currentTime, duration: element.duration, width: element.videoWidth };
    });
    expect(played.time).toBeGreaterThan(0.3);
    expect(played.duration).toBeGreaterThan(3);
    expect(played.width).toBeGreaterThan(0);
    await section.getByRole('button', { name: '−5 s' }).click();
    expect(await video.evaluate((element) => element.currentTime)).toBe(0);
    await section.getByTestId('recording-speed').selectOption('2');
    expect(await video.evaluate((element) => element.playbackRate)).toBe(2);
    await expect(section.getByTestId('recording-status')).toHaveText('Ready');

    // Download (TEST 09).
    const [download] = await Promise.all([dashboard.waitForEvent('download'), section.getByTestId('recording-download').click()]);
    expect(download.suggestedFilename()).toBe(`bugsnap-recording-${captureId}.webm`);

    await stopReplay(capturePage);
  });

  test('IR-05: capture after the duration → clip covers the last 15 s (at most 20 s)', async ({ context, openPopup, request }) => {
    const { popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(24_000);

    const capturePage = await captureBug(context, popup);
    await expect(capturePage.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });
    await expect(capturePage.locator('#recording-summary')).toContainText('before the capture');
    const preview = await previewDuration(capturePage);
    expect(preview).toBeGreaterThanOrEqual(14.5);
    expect(preview).toBeLessThanOrEqual(21);
    // The clip is joined from several 5 s segments: seek across the joins and decode a frame each time.
    const seeks = await capturePage.locator('#recording-preview').evaluate(async (video, duration) => {
      const results = [];
      for (const time of [1, 4.9, 5.1, 9.9, 10.1, duration - 0.3]) {
        video.currentTime = time;
        await new Promise((resolve, reject) => {
          video.addEventListener('seeked', resolve, { once: true });
          setTimeout(() => reject(new Error(`seek to ${time} timed out`)), 5000);
        });
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 18;
        canvas.getContext('2d').drawImage(video, 0, 0, 32, 18);
        const pixels = canvas.getContext('2d').getImageData(0, 0, 32, 18).data;
        results.push({ time, at: video.currentTime, painted: pixels.some((value, i) => i % 4 !== 3 && value > 0), error: video.error?.code ?? null });
      }
      return results;
    }, preview);
    for (const seek of seeks) {
      expect(seek.error, `seek to ${seek.time}`).toBeNull();
      expect(seek.painted, `frame at ${seek.time}`).toBe(true);
      expect(Math.abs(seek.at - seek.time)).toBeLessThan(0.5);
    }

    const captureId = await fillAndSave(capturePage, 'Instant Replay full clip');
    await expect(capturePage.locator('#ev-recording-status')).toContainText('Recording saved successfully', { timeout: 30_000 });
    const meta = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording`)).json();
    expect(meta.durationMs).toBeGreaterThanOrEqual(15_000);
    expect(meta.durationMs).toBeLessThanOrEqual(21_000);
    await stopReplay(capturePage);
  });

  test('IR-10: two captures in a row get their own recordings', async ({ context, openPopup, request }) => {
    const { popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(6_000);

    const first = await captureBug(context, popup);
    await expect(first.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });
    const firstId = await fillAndSave(first, 'Instant Replay bug one');
    await expect(first.locator('#ev-recording-status')).toContainText('Recording saved successfully', { timeout: 30_000 });

    const site = context.pages().find((page) => page.url() === SITE_URL);
    await site.waitForTimeout(4_000);
    const secondPopup = await openPopup(site);
    await expect(secondPopup.locator('#replay-status')).toHaveText('Recording');
    const second = await captureBug(context, secondPopup);
    await expect(second.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });
    const secondId = await fillAndSave(second, 'Instant Replay bug two');
    await expect(second.locator('#ev-recording-status')).toContainText('Recording saved successfully', { timeout: 30_000 });

    const one = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${firstId}/recording`)).json();
    const two = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${secondId}/recording`)).json();
    expect(one.id).not.toBe(two.id);
    expect(one.captureId).toBe(firstId);
    expect(two.captureId).toBe(secondId);
    expect(inspectWebm(await downloadRecording(request, secondId)).ok).toBe(true);
    await stopReplay(second);
  });

  test('IR-14/15: upload failure keeps the bug, shows the reason, and Retry upload works', async ({ context, openPopup, request }) => {
    const { popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(4_000);
    const capturePage = await captureBug(context, popup);
    await expect(capturePage.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });

    // The network drops only the video upload.
    await capturePage.route('**/api/captures/*/recording', (route) => route.abort('connectionreset'));
    const captureId = await fillAndSave(capturePage, 'Instant Replay upload failure');
    const status = capturePage.locator('#ev-recording-status');
    await expect(status).toContainText('Video could not be attached', { timeout: 30_000 });
    await expect(status).toContainText('The bug was saved with its screenshot');
    expect((await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}`)).status()).toBe(200);
    expect((await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording`)).status()).toBe(404);
    expect(await clipCount(capturePage)).toBe(1); // kept for the retry

    await capturePage.unroute('**/api/captures/*/recording');
    await capturePage.getByRole('button', { name: 'Retry upload' }).click();
    await expect(status).toContainText('Recording saved successfully', { timeout: 30_000 });
    await expect(capturePage.getByRole('button', { name: 'Retry upload' })).toBeHidden();
    expect((await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording`)).status()).toBe(200);
    expect(await clipCount(capturePage)).toBe(0);
    await stopReplay(capturePage);
  });

  test('IR-17: removing the recording saves the bug without video', async ({ context, openPopup, request }) => {
    const { popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(3_000);
    const capturePage = await captureBug(context, popup);
    await expect(capturePage.locator('#recording-attached')).toBeVisible({ timeout: 15_000 });

    const uploads = [];
    capturePage.on('request', (r) => r.url().endsWith('/recording') && uploads.push(r));
    await capturePage.getByRole('button', { name: 'Remove recording' }).click();
    await expect(capturePage.locator('#recording-removed')).toBeVisible();
    const captureId = await fillAndSave(capturePage, 'Instant Replay removed');
    await capturePage.waitForTimeout(1_000);
    expect(uploads).toHaveLength(0);
    expect((await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}/recording`)).status()).toBe(404);
    expect(await clipCount(capturePage)).toBe(0);

    const dashboard = await context.newPage();
    await dashboard.goto(`${WORKFLOW_FRONTEND_URL}/captures/${captureId}`);
    await expect(dashboard.getByTestId('no-recording')).toHaveText('No screen recording attached.');
    await stopReplay(capturePage);
  });

  test('IR-11: closing the recorded tab stops recording with a clear message', async ({ context, openPopup }) => {
    const { site, popup } = await startReplay({ context, openPopup });
    await popup.waitForTimeout(2_000);
    await site.close();
    await expect(popup.locator('#replay-status')).toHaveText('Stopped', { timeout: 15_000 });
    await expect(popup.locator('#replay-message')).toHaveText('Screen recording stopped because the tab closed.');
    await expect.poll(() => offscreenOpen(popup)).toBe(false);
  });

  test('IR-12: an excluded site pauses recording and recording resumes when the tab leaves it', async ({ context, openPopup }) => {
    // Recording starts on 127.0.0.1; "localhost" is excluded.
    const { site, popup } = await startReplay({ context, openPopup }, { excluded: 'localhost' });

    await site.goto(OTHER_HOST_URL);
    await expect.poll(async () => (await replayState(popup)).status, { timeout: 15_000 }).toBe('paused');
    expect((await replayState(popup)).pausedBy).toBe('excluded');
    await expect(popup.locator('#replay-message')).toContainText('excluded list');

    await site.goto(SITE_URL);
    await expect.poll(async () => (await replayState(popup)).status, { timeout: 15_000 }).toBe('recording');
    await popup.getByRole('button', { name: 'Stop Recording' }).click();
  });

  test('IR-12b: Instant Replay cannot be enabled on an excluded site', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(OTHER_HOST_URL);
    const popup = await openPopup(site);
    await setDuration(popup, 15, 'localhost');
    await popup.getByRole('button', { name: 'Enable Instant Replay' }).click();
    await expect(popup.locator('#replay-message')).toContainText('excluded list');
    expect((await replayState(popup)).status).toBe('off');
    expect(await offscreenOpen(popup)).toBe(false);
  });
});

// --- without the tab-capture grant ------------------------------------------------------------

test.describe('Instant Replay without permission', () => {
  test('IR-13: permission denied → clear message, nothing is recorded', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(SITE_URL);
    const popup = await openPopup(site);
    await popup.getByRole('button', { name: 'Enable Instant Replay' }).click();
    await expect(popup.locator('#replay-message')).toContainText('Recording permission was not granted');
    expect((await replayState(popup)).status).toBe('off');
    expect(await offscreenOpen(popup)).toBe(false);
  });

  test('IR-16: with Instant Replay off, Capture Bug works exactly as before (no video, no upload)', async ({ context, openPopup, request }) => {
    const site = await context.newPage();
    await site.goto(SITE_URL);
    const popup = await openPopup(site);
    const capturePage = await captureBug(context, popup);
    const uploads = [];
    capturePage.on('request', (r) => r.url().endsWith('/recording') && uploads.push(r));
    await expect(capturePage.locator('#recording-card')).toBeHidden();
    const captureId = await fillAndSave(capturePage, 'No Instant Replay');
    await expect(capturePage.locator('#ev-recording-section')).toBeHidden();
    expect(uploads).toHaveLength(0);
    const capture = await (await request.get(`${TEST_BACKEND_URL}/api/captures/${captureId}`)).json();
    expect(capture.recording).toBeNull();
    expect(capture.screenshot.sizeBytes).toBeGreaterThan(1000);
  });
});

// --- Chrome still running the previous version of the extension -------------------------------

test.describe('Instant Replay after an update that was not reloaded', () => {
  // The running manifest has no recording permissions (as when manifest.json changed but the
  // extension was not reloaded in chrome://extensions; popup files are read fresh from disk).
  test.use({ extensionPermissions: ['activeTab', 'storage', 'tabs'] });

  test('IR-18: the popup asks for a reload (not a newer Chrome), and Capture Bug works without video', async ({ context, openPopup }) => {
    const site = await context.newPage();
    await site.goto(SITE_URL);
    const popup = await openPopup(site);

    await expect(popup.locator('#replay-status')).toHaveText('Reload needed');
    await expect(popup.locator('#replay-status')).not.toHaveText('Failed');
    await expect(popup.locator('#replay-message')).toContainText('Open chrome://extensions and click the Reload button on BugSnap AI');
    await expect(popup.locator('#replay-message')).not.toContainText('Chrome 116');
    await expect(popup.locator('#replay-message')).toContainText('Load unpacked');
    // Only the explanation: no recording controls, and the popup stays within Chrome's 600 px.
    await expect(popup.getByRole('button', { name: 'Enable Instant Replay' })).toBeHidden();
    await expect(popup.getByRole('button', { name: 'Options' })).toBeHidden();
    await expect(popup.locator('#replay-active')).toBeHidden();
    // Under load Chrome can still report the page as loading; the popup then shows a temporary
    // "still loading" notice. Measure the settled popup, as a person sees it after the page loads.
    await expect(popup.locator('#restricted-notice')).toBeHidden({ timeout: 15_000 });
    await popup.setViewportSize({ width: 800, height: 600 });
    const shown = await popup.locator('.popup :is(p, div)[id]:visible').evaluateAll((nodes) => nodes.map((n) => n.id).join(', '));
    expect((await popup.locator('.popup').boundingBox()).height, `visible: ${shown}`).toBeLessThanOrEqual(600);
    await popup.locator('.popup').screenshot({ path: process.env.IR18_SHOT || test.info().outputPath('reload-needed.png') });
    // Still no status polling turning it into "Failed" later.
    await popup.waitForTimeout(2_500);
    await expect(popup.locator('#replay-status')).toHaveText('Reload needed');

    const capturePage = await captureBug(context, popup);
    await expect(capturePage.locator('#screenshot-preview')).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(capturePage.locator('#recording-card')).toBeHidden();
  });
});
