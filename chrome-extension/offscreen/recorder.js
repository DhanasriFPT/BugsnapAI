// Instant Replay recorder (offscreen document).
//
// Manifest V3 service workers can be stopped at any time, so the video stream and the
// MediaRecorders live here. The service worker creates this document when the tester enables
// Instant Replay and closes it when recording stops, which ends the stream and frees memory.
//
// Messages (from the service worker, target "offscreen"):
//   replay:start { streamId, settings }  replay:pause  replay:resume  replay:stop
//   replay:snapshot { clipId }           replay:stats
// Events (to the service worker): replay:event { event: 'ended' | 'error', message }
import { RollingBuffer } from '../shared/replay/rollingBuffer.js';
import { PROFILES, chooseMimeType } from '../shared/replay/settings.js';
import { setWebmDuration } from '../shared/replay/webmDuration.js';
import { concatWebmSegments } from '../shared/replay/webmConcat.js';
import { saveClip } from '../shared/replay/clipStore.js';

const TICK_MS = 500;
const TIMESLICE_MS = 1000;
// Buffered segments: one encoder, so this is roughly N + N/3 seconds of video (a few MB).
const MAX_BUFFER_BYTES = 120 * 1024 * 1024;
export const MAX_CLIP_BYTES = 100 * 1024 * 1024;
const VALIDATE_TIMEOUT_MS = 10_000;

let stream = null;
let buffer = null;
let ticker = null;
let mimeType = null;

function report(event, message) {
  chrome.runtime.sendMessage({ target: 'background', type: 'replay:event', event, message }).catch(() => {});
}

function createRecorderFactory(profile) {
  return () => {
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: profile.videoBitsPerSecond });
    const chunks = [];
    let size = 0;
    let discarded = false;
    recorder.addEventListener('dataavailable', (event) => {
      if (discarded || !event.data.size) return;
      chunks.push(event.data);
      size += event.data.size;
    });
    recorder.addEventListener('error', (event) => {
      console.error('[BugSnap AI] Instant Replay recorder error:', event.error);
      report('error', `Screen recording failed: ${event.error?.message || 'the browser stopped the recorder'}.`);
    });
    return {
      start: () => recorder.start(TIMESLICE_MS),
      pause: () => recorder.state === 'recording' && recorder.pause(),
      resume: () => recorder.state === 'paused' && recorder.resume(),
      sizeBytes: () => size,
      stop: () =>
        new Promise((resolve) => {
          const finish = () => resolve(new Blob(chunks, { type: 'video/webm' }));
          if (recorder.state === 'inactive') return finish();
          recorder.addEventListener('stop', finish, { once: true });
          recorder.stop();
        }),
      discard: () => {
        discarded = true;
        chunks.length = 0;
        size = 0;
        if (recorder.state !== 'inactive') recorder.stop();
      },
    };
  };
}

function releaseStream() {
  clearInterval(ticker);
  ticker = null;
  buffer?.stop();
  buffer = null;
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = null;
}

async function start({ streamId, settings }) {
  releaseStream();
  mimeType = chooseMimeType((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error('This browser cannot record WebM video, so Instant Replay is not available.');
  const profile = PROFILES[settings.profile] ?? PROFILES.standard;
  // Tab video only: no microphone and no tab or system audio.
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
        maxWidth: profile.maxWidth,
        maxHeight: profile.maxHeight,
        maxFrameRate: profile.frameRate,
      },
    },
  });
  const [track] = stream.getVideoTracks();
  // The tab closed, navigated to a page that cannot be captured, or capture was revoked.
  track.addEventListener('ended', () => {
    if (!buffer || buffer.state === 'stopped') return;
    releaseStream();
    report('ended', 'Screen recording stopped: the browser ended the tab capture.');
  });
  buffer = new RollingBuffer({ durationMs: settings.durationSeconds * 1000, maxBytes: MAX_BUFFER_BYTES, createRecorder: createRecorderFactory(profile) });
  buffer.start();
  ticker = setInterval(() => buffer?.tick(), TICK_MS);
  const { width, height, frameRate } = track.getSettings();
  return { mimeType, width, height, frameRate };
}

/** Loads the clip into a video element: only a file the browser can play is accepted. */
function validatePlayable(blob) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    const url = URL.createObjectURL(blob);
    const done = (fn, value) => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      fn(value);
    };
    const timer = setTimeout(() => done(reject, new Error('the video could not be read in time')), VALIDATE_TIMEOUT_MS);
    video.addEventListener('loadedmetadata', () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) done(resolve, { width: video.videoWidth, height: video.videoHeight, duration: video.duration });
      else done(reject, new Error('the video has no picture'));
    }, { once: true });
    video.addEventListener('error', () => done(reject, new Error(`the browser cannot play it (code ${video.error?.code ?? '?'})`)), { once: true });
    video.src = url;
  });
}

/**
 * Joins the buffered segments into one WebM. If they cannot be joined safely, the newest
 * segment alone is used (a shorter clip, reported as incomplete).
 */
async function buildClip(clip, targetMs) {
  const parts = [];
  for (const part of clip.parts) parts.push({ bytes: new Uint8Array(await part.blob.arrayBuffer()), durationMs: part.durationMs });
  if (!parts.some((part) => part.bytes.length > 0)) throw new Error('The recording is empty.');
  const joined = parts.length > 1 ? concatWebmSegments(parts) : null;
  // "Complete" is judged on the joined video itself (frameless leading segments are left out).
  if (joined) return { bytes: joined.bytes, durationMs: joined.durationMs, complete: clip.complete && joined.durationMs >= targetMs - 250 };
  if (parts.length > 1) console.warn('[BugSnap AI] Instant Replay: segments could not be joined; attaching the newest segment only.');
  const newest = parts.findLast((part) => part.bytes.length > 0);
  return { bytes: newest.bytes, durationMs: newest.durationMs, complete: parts.length === 1 && clip.complete };
}

async function snapshot({ clipId }) {
  if (!buffer) throw new Error('Instant Replay is not recording.');
  const clip = await buffer.snapshot();
  if (!clip) throw new Error('Nothing has been recorded yet.');
  const built = await buildClip(clip, buffer.durationMs);
  if (built.bytes.length > MAX_CLIP_BYTES) throw new Error('The recording is too large to attach.');
  // Duration lets players show the length and seek; if it cannot be added safely, the original is kept.
  const withDuration = setWebmDuration(built.bytes, built.durationMs);
  const blob = new Blob([withDuration ?? built.bytes], { type: 'video/webm' });
  let picture;
  try {
    picture = await validatePlayable(blob);
  } catch (error) {
    throw new Error(`The recording is not a playable video: ${error.message}.`);
  }
  const meta = {
    mimeType: 'video/webm',
    sizeBytes: blob.size,
    durationMs: Math.round(built.durationMs),
    complete: built.complete,
    startedAt: new Date(clip.startedAt).toISOString(),
    endedAt: new Date(clip.endedAt).toISOString(),
    width: picture.width,
    height: picture.height,
    durationAdded: Boolean(withDuration),
  };
  await saveClip({ clipId, blob, meta });
  return meta;
}

const handlers = {
  'replay:start': start,
  'replay:pause': () => buffer?.pause(),
  'replay:resume': () => buffer?.resume(),
  'replay:stop': () => releaseStream(),
  'replay:snapshot': snapshot,
  'replay:stats': () => buffer?.stats() ?? null,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'offscreen' || !handlers[message.type]) return false;
  Promise.resolve()
    .then(() => handlers[message.type](message))
    .then((result) => sendResponse({ ok: true, result: result ?? null }))
    .catch((error) => {
      console.error(`[BugSnap AI] Instant Replay ${message.type} failed:`, error);
      sendResponse({ ok: false, error: error?.message || String(error), name: error?.name || 'Error' });
    });
  return true;
});
