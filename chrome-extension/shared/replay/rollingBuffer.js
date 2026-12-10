// Rolling buffer of the last N seconds of a tab, recorded with ONE encoder at a time.
//
// A MediaRecorder writes one WebM file whose later chunks cannot be cut off from the front. So
// the recorder is restarted every `stepMs` (N/3) of recorded time: the buffer is a list of short,
// complete WebM segments that each start with a key frame, plus the segment being recorded now.
// Segments older than needed are dropped. When a bug is captured, the current segment is closed
// (a new one starts at once, so recording goes on) and the newest segments that together cover
// at least N seconds are returned; the offscreen document joins them into one WebM
// (webmConcat.js). The clip covers between N and N + stepMs seconds (less when less has been
// recorded). Segments are not used up by a capture, so two quick captures both get N seconds.
//
// Why not one recorder per overlap window: several encoders running at once cost several times
// the CPU and memory (measured: about 4x at 1280x720), with no gain in video quality.
//
// Time is "recorded time": paused periods (Pause, excluded pages) do not count and are not in
// the video. The clock and recorders are injected so the logic can be unit-tested.

/**
 * @typedef {object} Recorder
 * @property {() => void} start
 * @property {() => void} pause
 * @property {() => void} resume
 * @property {() => Promise<Blob>} stop     - finishes the file
 * @property {() => void} discard           - stops and throws the data away
 * @property {() => number} sizeBytes       - bytes recorded so far
 */

export class RollingBuffer {
  /**
   * @param {{ durationMs: number, stepMs?: number, maxBytes?: number, now?: () => number,
   *           createRecorder: () => Recorder }} options
   */
  constructor({ durationMs, stepMs, maxBytes = 100 * 1024 * 1024, now = () => Date.now(), createRecorder }) {
    if (!(durationMs > 0)) throw new Error('durationMs must be positive');
    this.durationMs = durationMs;
    this.stepMs = stepMs ?? Math.round(durationMs / 3);
    this.maxBytes = maxBytes;
    this.now = now;
    this.createRecorder = createRecorder;
    /** @type {'idle'|'recording'|'paused'|'stopped'} */
    this.state = 'idle';
    /** The segment being recorded. @type {null | { recorder: Recorder, activeMs: number, resumedAt: number, startedAt: number }} */
    this.current = null;
    /** Finished segments, oldest first. @type {Array<{ recorder: Recorder, blob: Promise<Blob>, durationMs: number, startedAt: number, endedAt: number }>} */
    this.segments = [];
    this.queue = Promise.resolve();
    this.droppedForMemory = 0;
  }

  currentMs() {
    const entry = this.current;
    if (!entry) return 0;
    return entry.activeMs + (this.state === 'recording' ? this.now() - entry.resumedAt : 0);
  }

  startSegment() {
    const recorder = this.createRecorder();
    recorder.start();
    const now = this.now();
    this.current = { recorder, activeMs: 0, resumedAt: now, startedAt: now };
  }

  /** Closes the current segment; when `continueRecording`, the next one starts first (no gap). */
  closeSegment(continueRecording) {
    const entry = this.current;
    if (!entry) return;
    const durationMs = this.currentMs();
    const endedAt = this.now();
    if (continueRecording) this.startSegment();
    else this.current = null;
    this.segments.push({ recorder: entry.recorder, blob: entry.recorder.stop(), durationMs, startedAt: entry.startedAt, endedAt });
  }

  start() {
    if (this.state === 'recording') return;
    this.state = 'recording';
    if (!this.current) this.startSegment();
  }

  /** Call regularly (every ~0.5 s): rotates the segment and drops ones no longer needed. */
  tick() {
    if (this.state !== 'recording') return;
    if (!this.current) this.startSegment();
    else if (this.currentMs() >= this.stepMs) this.closeSegment(true);
    this.prune();
  }

  bufferedMs() {
    return this.currentMs() + this.segments.reduce((sum, segment) => sum + segment.durationMs, 0);
  }

  prune() {
    // The oldest segment is not needed once the rest still cover the full duration.
    while (this.segments.length && this.bufferedMs() - this.segments[0].durationMs >= this.durationMs) {
      this.segments.shift();
    }
    // Memory guard: never keep more than maxBytes (drops history, never the current segment).
    while (this.segments.length && this.totalBytes() > this.maxBytes) {
      this.segments.shift();
      this.droppedForMemory += 1;
    }
  }

  totalBytes() {
    const current = this.current ? this.current.recorder.sizeBytes() : 0;
    return current + this.segments.reduce((sum, segment) => sum + segment.recorder.sizeBytes(), 0);
  }

  pause() {
    if (this.state !== 'recording') return;
    if (this.current) {
      this.current.activeMs += this.now() - this.current.resumedAt;
      this.current.recorder.pause();
    }
    this.state = 'paused';
  }

  resume() {
    if (this.state !== 'paused') return;
    this.state = 'recording';
    if (this.current) {
      this.current.resumedAt = this.now();
      this.current.recorder.resume();
    } else {
      this.startSegment();
    }
  }

  /**
   * The clip for a bug capture: the newest segments covering the duration, oldest first.
   * Recording goes on. Captures are handled one at a time, in order.
   * @returns {Promise<null | { parts: Array<{ blob: Blob, durationMs: number }>, durationMs: number,
   *   complete: boolean, startedAt: number, endedAt: number }>}
   */
  snapshot() {
    const run = this.queue.then(() => this.takeSnapshot());
    this.queue = run.catch(() => {});
    return run;
  }

  async takeSnapshot() {
    if (!['recording', 'paused'].includes(this.state)) return null;
    this.closeSegment(this.state === 'recording');
    this.prune();
    const chosen = [];
    let durationMs = 0;
    for (let i = this.segments.length - 1; i >= 0 && durationMs < this.durationMs; i -= 1) {
      chosen.unshift(this.segments[i]);
      durationMs += this.segments[i].durationMs;
    }
    if (chosen.length === 0) return null;
    const blobs = await Promise.all(chosen.map((segment) => segment.blob));
    return {
      parts: chosen.map((segment, i) => ({ blob: blobs[i], durationMs: segment.durationMs })),
      durationMs,
      complete: durationMs >= this.durationMs,
      startedAt: chosen[0].startedAt,
      endedAt: chosen.at(-1).endedAt,
    };
  }

  /** Stops recording and throws every buffered recording away. */
  stop() {
    this.current?.recorder.discard();
    this.current = null;
    this.segments = [];
    this.state = 'stopped';
  }

  stats() {
    return {
      state: this.state,
      recorders: this.current ? 1 : 0,
      segments: this.segments.length,
      bufferedMs: Math.min(this.bufferedMs(), this.durationMs + this.stepMs),
      totalBytes: this.totalBytes(),
      droppedForMemory: this.droppedForMemory,
    };
  }
}
