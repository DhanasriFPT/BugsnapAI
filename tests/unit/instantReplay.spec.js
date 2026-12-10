// Instant Replay logic that runs without a browser: the rolling buffer (with a fake clock and
// fake recorders), settings and domain exclusion, WebM duration patching (extension) and WebM
// validation (backend). Real tab recording is tested in tests/e2e/instantReplay.spec.js.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { RollingBuffer } from '../../chrome-extension/shared/replay/rollingBuffer.js';
import {
  DEFAULT_SETTINGS,
  chooseMimeType,
  isExcludedUrl,
  normalizeSettings,
  parseExcludedDomains,
  replayAvailability,
  replaySupport,
} from '../../chrome-extension/shared/replay/settings.js';
import { setWebmDuration } from '../../chrome-extension/shared/replay/webmDuration.js';
import { concatWebmSegments, parseWebmSegment } from '../../chrome-extension/shared/replay/webmConcat.js';
import { inspectWebm } from '../../backend/utils/webm.js';

const SAMPLE = fs.readFileSync(path.resolve('tests/fixtures/recordings/sample.webm'));
// Three consecutive real Chromium MediaRecorder segments (see tests/fixtures/recordings/generateSegments.js).
const SEGMENTS = [1, 2, 3].map((i) => new Uint8Array(fs.readFileSync(path.resolve(`tests/fixtures/recordings/segment-${i}.webm`))));

/** A fake MediaRecorder wrapper: records its calls and "grows" by bytesPerSecond while recording. */
function createHarness({ durationMs = 30_000, bytesPerSecond = 1000, maxBytes } = {}) {
  let clock = 0;
  const recorders = [];
  const buffer = new RollingBuffer({
    durationMs,
    maxBytes,
    now: () => clock,
    createRecorder: () => {
      const recorder = {
        id: recorders.length,
        state: 'new',
        startedAt: null,
        recordedMs: 0,
        lastResume: null,
        start() {
          this.state = 'recording';
          this.startedAt = clock;
          this.lastResume = clock;
        },
        pause() {
          this.recordedMs += clock - this.lastResume;
          this.state = 'paused';
        },
        resume() {
          this.lastResume = clock;
          this.state = 'recording';
        },
        sizeBytes() {
          if (this.state === 'discarded') return 0;
          const live = this.state === 'recording' ? clock - this.lastResume : 0;
          return Math.round(((this.recordedMs + live) / 1000) * bytesPerSecond);
        },
        async stop() {
          if (this.state === 'recording') this.recordedMs += clock - this.lastResume;
          this.state = 'stopped';
          const size = this.sizeBytes();
          return { size, recorderId: this.id };
        },
        discard() {
          this.state = 'discarded';
        },
      };
      recorders.push(recorder);
      return recorder;
    },
  });
  /** Advances the clock in 500 ms ticks, like the offscreen document does. */
  const advance = (ms) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 500) {
      clock += Math.min(500, ms - elapsed);
      buffer.tick();
    }
  };
  const live = () => recorders.filter((r) => r.state === 'recording' || r.state === 'paused');
  return { buffer, recorders, advance, live, now: () => clock };
}

test.describe('RollingBuffer', () => {
  const total = (clip) => clip.parts.reduce((sum, part) => sum + part.durationMs, 0);

  test('a capture before the duration is reached returns everything recorded so far', async () => {
    const { buffer, advance } = createHarness();
    buffer.start();
    advance(8_000);
    const clip = await buffer.snapshot();
    expect(clip.durationMs).toBe(8_000);
    expect(clip.parts).toHaveLength(1);
    expect(clip.complete).toBe(false);
    expect(clip.startedAt).toBe(0);
    expect(clip.endedAt).toBe(8_000);
  });

  test('after the duration, the clip covers between N and N + N/3 seconds', async () => {
    for (const elapsed of [30_000, 34_500, 41_000, 95_000, 600_000]) {
      const { buffer, advance } = createHarness();
      buffer.start();
      advance(elapsed);
      const clip = await buffer.snapshot();
      expect(clip.complete, `after ${elapsed} ms`).toBe(true);
      expect(clip.durationMs, `after ${elapsed} ms`).toBeGreaterThanOrEqual(30_000);
      expect(clip.durationMs, `after ${elapsed} ms`).toBeLessThanOrEqual(40_000);
      expect(total(clip)).toBe(clip.durationMs);
      expect(clip.endedAt - clip.startedAt).toBe(clip.durationMs); // consecutive, no gaps
      expect(clip.endedAt).toBe(elapsed); // ends at the moment of the capture
    }
  });

  test('works for every duration option (15, 30, 60 s)', async () => {
    for (const seconds of [15, 30, 60]) {
      const durationMs = seconds * 1000;
      const { buffer, advance } = createHarness({ durationMs });
      buffer.start();
      advance(durationMs * 4);
      const clip = await buffer.snapshot();
      expect(clip.durationMs).toBeGreaterThanOrEqual(durationMs);
      expect(clip.durationMs).toBeLessThanOrEqual(durationMs + Math.round(durationMs / 3));
    }
  });

  test('only ONE encoder runs at a time, and old segments are dropped', () => {
    const { buffer, advance, live, recorders } = createHarness();
    buffer.start();
    for (let i = 0; i < 120; i += 1) {
      advance(5_000);
      expect(live()).toHaveLength(1);
      expect(buffer.stats().recorders).toBe(1);
      expect(buffer.stats().segments).toBeLessThanOrEqual(4);
      expect(buffer.stats().bufferedMs).toBeLessThanOrEqual(40_000);
    }
    expect(recorders.length).toBeGreaterThan(55); // rotated every 10 s for 10 minutes
  });

  test('paused time is not counted and the encoder is paused and resumed', async () => {
    const { buffer, advance, live } = createHarness();
    buffer.start();
    advance(10_000);
    buffer.pause();
    expect(buffer.stats().state).toBe('paused');
    expect(live().every((r) => r.state === 'paused')).toBe(true);
    const created = live().length;
    advance(60_000); // ticks do nothing while paused
    expect(live()).toHaveLength(created);
    buffer.resume();
    expect(live().every((r) => r.state === 'recording')).toBe(true);
    advance(5_000);
    const clip = await buffer.snapshot();
    expect(clip.durationMs).toBe(15_000); // 10 s + 5 s, the paused minute is not in it
  });

  test('capturing while paused still returns the clip, and recording resumes later', async () => {
    const { buffer, advance, live } = createHarness();
    buffer.start();
    advance(12_000);
    buffer.pause();
    const clip = await buffer.snapshot();
    expect(clip.durationMs).toBe(12_000);
    expect(live()).toHaveLength(0); // nothing records while paused
    buffer.resume();
    expect(live()).toHaveLength(1);
    advance(5_000);
    expect((await buffer.snapshot()).durationMs).toBe(17_000);
  });

  test('recording continues after a capture so the next bug gets its own clip', async () => {
    const { buffer, advance, live } = createHarness();
    buffer.start();
    advance(50_000);
    const first = await buffer.snapshot();
    expect(live()).toHaveLength(1);
    advance(35_000);
    const second = await buffer.snapshot();
    expect(second.complete).toBe(true);
    expect(second.startedAt).toBeGreaterThan(first.startedAt);
    expect(second.endedAt).toBe(85_000);
  });

  test('rapid captures are handled one at a time and EACH gets the full duration', async () => {
    const { buffer, advance } = createHarness();
    buffer.start();
    advance(45_000);
    const clips = await Promise.all([buffer.snapshot(), buffer.snapshot(), buffer.snapshot()]);
    for (const clip of clips) {
      expect(clip.complete).toBe(true);
      expect(clip.durationMs).toBeGreaterThanOrEqual(30_000);
      expect(clip.durationMs).toBeLessThanOrEqual(40_000);
      expect(clip.endedAt).toBe(45_000);
    }
  });

  test('the memory limit drops the oldest history, never the current segment', async () => {
    const { buffer, advance, live } = createHarness({ bytesPerSecond: 100_000, maxBytes: 2_000_000 });
    buffer.start();
    for (let i = 0; i < 20; i += 1) {
      advance(5_000);
      expect(buffer.stats().totalBytes).toBeLessThanOrEqual(2_000_000 + 1_000_000); // + at most one step
      expect(live()).toHaveLength(1);
    }
    expect(buffer.stats().droppedForMemory).toBeGreaterThan(0);
    const clip = await buffer.snapshot();
    expect(clip.complete).toBe(false); // honest: a shorter clip than asked for
  });

  test('stop discards every buffered recording and captures return nothing', async () => {
    const { buffer, advance, recorders } = createHarness();
    buffer.start();
    advance(40_000);
    buffer.stop();
    expect(recorders.some((r) => r.state === 'recording' || r.state === 'paused')).toBe(false);
    expect(recorders.at(-1).state).toBe('discarded');
    expect(buffer.stats()).toMatchObject({ state: 'stopped', recorders: 0, segments: 0, bufferedMs: 0, totalBytes: 0 });
    expect(await buffer.snapshot()).toBeNull();
  });

  test('a capture before recording starts returns nothing', async () => {
    const { buffer } = createHarness();
    expect(await buffer.snapshot()).toBeNull();
  });

  test('rejects an invalid duration', () => {
    expect(() => new RollingBuffer({ durationMs: 0, createRecorder: () => null })).toThrow();
  });
});

test.describe('Instant Replay settings', () => {
  test('normalizeSettings keeps valid values and replaces invalid ones', () => {
    expect(normalizeSettings(undefined)).toEqual({ ...DEFAULT_SETTINGS, excludedDomains: [] });
    expect(normalizeSettings({ durationSeconds: 60, profile: 'low', excludedDomains: ['bank.example.com'] })).toEqual({
      durationSeconds: 60,
      profile: 'low',
      excludedDomains: ['bank.example.com'],
    });
    expect(normalizeSettings({ durationSeconds: 45, profile: 'ultra', excludedDomains: ['not a domain', 3] })).toEqual({
      durationSeconds: 30,
      profile: 'standard',
      excludedDomains: [],
    });
  });

  test('parseExcludedDomains accepts hosts and URLs and reports invalid entries', () => {
    const { domains, invalid } = parseExcludedDomains(
      'Bank.Example.com\nhttps://mail.example.org/inbox, *.hr.example.net\nbank.example.com\nnot_a domain!'
    );
    expect(domains).toEqual(['bank.example.com', 'mail.example.org', 'hr.example.net']);
    expect(invalid).toEqual(['not_a', 'domain!']);
  });

  test('isExcludedUrl matches the domain and its subdomains only', () => {
    const domains = ['bank.example.com'];
    expect(isExcludedUrl('https://bank.example.com/login', domains)).toBe(true);
    expect(isExcludedUrl('https://secure.bank.example.com/', domains)).toBe(true);
    expect(isExcludedUrl('https://notbank.example.com/', domains)).toBe(false);
    expect(isExcludedUrl('https://example.com/', domains)).toBe(false);
    expect(isExcludedUrl('not a url', domains)).toBe(false);
  });

  test('chooseMimeType prefers VP8 and returns null when WebM is unsupported', () => {
    expect(chooseMimeType(() => true)).toBe('video/webm;codecs=vp8');
    expect(chooseMimeType((type) => type === 'video/webm')).toBe('video/webm');
    expect(chooseMimeType(() => false)).toBeNull();
    expect(chooseMimeType(() => { throw new Error('boom'); })).toBeNull();
  });

  test('replayAvailability: an extension not reloaded after the update asks for a reload, not a newer browser', () => {
    const apis = { tabCapture: { getMediaStreamId() {} }, offscreen: { createDocument() {} } };
    const running = (permissions, extra = apis) => ({ runtime: { getManifest: () => ({ permissions }) }, ...extra });

    expect(replayAvailability(running(['activeTab', 'storage', 'tabCapture', 'offscreen']))).toEqual({ available: true });

    // The situation of a Chrome still running the previous manifest (no recording permissions,
    // so Chrome does not expose the APIs either).
    const old = replayAvailability(running(['activeTab', 'storage'], {}));
    expect(old).toMatchObject({ available: false, reason: 'reload', label: 'Reload needed' });
    expect(old.message).toContain('chrome://extensions');
    expect(old.message).toContain('Reload');
    expect(old.message).not.toContain('Chrome 116');

    // Permissions present but the browser lacks the APIs: a browser problem.
    const unsupported = replayAvailability(running(['activeTab', 'storage', 'tabCapture', 'offscreen'], {}));
    expect(unsupported).toMatchObject({ available: false, reason: 'unsupported', label: 'Unavailable' });
    expect(unsupported.message).toContain('Chrome 116');
  });

  test('replaySupport reports the missing browser APIs', () => {
    expect(replaySupport({ tabCapture: { getMediaStreamId() {} }, offscreen: { createDocument() {} } })).toEqual({
      supported: true,
      missing: [],
    });
    expect(replaySupport({})).toEqual({ supported: false, missing: ['tab capture', 'offscreen documents'] });
    expect(replaySupport(undefined).supported).toBe(false);
  });
});

test.describe('WebM duration and validation', () => {
  test('the real sample is a valid VP8 recording without a duration', () => {
    expect(inspectWebm(SAMPLE)).toEqual({ ok: true, codec: 'V_VP8', width: 1280, height: 720, durationMs: null });
  });

  test('setWebmDuration writes a duration the backend reads back, and is idempotent', () => {
    const patched = setWebmDuration(new Uint8Array(SAMPLE), 4000);
    expect(patched).not.toBeNull();
    expect(patched.length).toBe(SAMPLE.length + 11);
    expect(inspectWebm(Buffer.from(patched))).toMatchObject({ ok: true, durationMs: 4000 });

    const again = setWebmDuration(patched, 5250);
    expect(again.length).toBe(patched.length); // overwritten in place
    expect(inspectWebm(Buffer.from(again)).durationMs).toBe(5250);
  });

  test('setWebmDuration refuses data that is not WebM', () => {
    expect(setWebmDuration(new Uint8Array([1, 2, 3, 4]), 1000)).toBeNull();
  });

  test('inspectWebm rejects garbage, empty and truncated files', () => {
    expect(inspectWebm(Buffer.from('hello world')).ok).toBe(false);
    expect(inspectWebm(Buffer.alloc(0)).ok).toBe(false);
    for (const length of [40, 160, 170, 200]) {
      expect(inspectWebm(SAMPLE.subarray(0, length)).ok, `truncated to ${length} bytes`).toBe(false);
    }
  });
});

test.describe('Joining WebM segments', () => {
  test('each real segment parses and starts with a key frame', () => {
    for (const bytes of SEGMENTS) {
      const part = parseWebmSegment(bytes);
      expect(part).not.toBeNull();
      expect(part.startsWithKeyframe).toBe(true);
      expect(part.timecodeScale).toBe(1_000_000);
      expect(part.lastBlock - part.firstBlock).toBeGreaterThan(1500);
    }
  });

  test('three segments join into one valid WebM with consecutive time', () => {
    const joined = concatWebmSegments(SEGMENTS);
    expect(joined.segmentsUsed).toBe(3);
    const spans = SEGMENTS.map((bytes) => parseWebmSegment(bytes)).map((p) => p.lastBlock - p.firstBlock);
    const minimum = spans.reduce((a, b) => a + b, 0);
    expect(joined.durationMs).toBeGreaterThan(minimum);
    expect(joined.durationMs).toBeLessThan(minimum + 3 * 200);
    // The joined file parses again: its clusters' times only go forward.
    const reparsed = parseWebmSegment(joined.bytes);
    const times = reparsed.clusters.map((cluster) => cluster.timecode);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(reparsed.clusters.length).toBe(SEGMENTS.map((b) => parseWebmSegment(b).clusters.length).reduce((a, b) => a + b, 0));
    // With its duration written, the backend accepts it as a real recording.
    const final = setWebmDuration(joined.bytes, joined.durationMs);
    expect(inspectWebm(Buffer.from(final))).toEqual({ ok: true, codec: 'V_VP8', width: 640, height: 360, durationMs: Math.round(joined.durationMs) });
  });

  test('segments are placed at their recorded time, so still periods keep their real length', () => {
    // Tab capture sends frames only when the page changes: a segment's frames can end long
    // before the segment does. The recorded time places the next segment.
    const joined = concatWebmSegments(SEGMENTS.map((bytes) => ({ bytes, durationMs: 5000 })));
    expect(joined.durationMs).toBe(15_000);
    const clusters = parseWebmSegment(joined.bytes).clusters.map((cluster) => cluster.timecode);
    expect(clusters[0]).toBe(0);
    expect(clusters).toContain(5000);
    expect(clusters).toContain(10_000);
    // Never overlapping: a recorded time shorter than the frames is ignored.
    expect(concatWebmSegments(SEGMENTS.map((bytes) => ({ bytes, durationMs: 10 }))).durationMs).toBeGreaterThan(5500);
  });

  test('empty and frameless segments still count as time, leading ones are left out', () => {
    const empty = new Uint8Array(0);
    const joined = concatWebmSegments([
      { bytes: empty, durationMs: 4000 },
      { bytes: SEGMENTS[0], durationMs: 3000 },
      { bytes: empty, durationMs: 2000 },
      { bytes: SEGMENTS[1], durationMs: 3000 },
    ]);
    expect(joined.segmentsUsed).toBe(2);
    expect(joined.durationMs).toBe(8000); // the leading 4 s are left out; the 2 s gap is kept
    expect(parseWebmSegment(joined.bytes).clusters.map((c) => c.timecode)).toContain(5000);
  });

  test('a single segment is returned as it is (re-muxed)', () => {
    const joined = concatWebmSegments([SEGMENTS[0]]);
    expect(joined.segmentsUsed).toBe(1);
    expect(inspectWebm(Buffer.from(joined.bytes)).ok).toBe(true);
  });

  test('refuses data that is not a WebM segment', () => {
    expect(concatWebmSegments([SEGMENTS[0], new Uint8Array([1, 2, 3, 4])])).toBeNull();
    expect(concatWebmSegments([])).toBeNull();
  });

  test('a segment that does not start with a key frame is refused', () => {
    // Cut the leading key frame out of segment 2 (Chrome's clusters have an unknown size, so no
    // size needs rewriting): the segment then starts with a frame that depends on it.
    const original = SEGMENTS[1];
    const first = parseWebmSegment(original).clusters[0].children[0];
    const start = first.byteOffset - original.byteOffset;
    const broken = new Uint8Array(original.length - first.length);
    broken.set(original.subarray(0, start), 0);
    broken.set(original.subarray(start + first.length), start);
    expect(parseWebmSegment(original).startsWithKeyframe).toBe(true);
    expect(parseWebmSegment(broken).startsWithKeyframe).toBe(false);
    expect(concatWebmSegments([SEGMENTS[0], broken])).toBeNull();
  });
});
