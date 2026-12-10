// Joins consecutive MediaRecorder WebM segments into one WebM file, without re-encoding.
//
// Instant Replay records with ONE encoder and restarts it every few seconds, so the buffer is a
// list of short, complete WebM files that each start with a key frame. To build the clip, the
// newest segments are joined: the first segment's EBML header, Segment Info and Tracks are kept,
// and the Clusters of every segment are copied with their Cluster Timecode shifted so the
// segments follow each other. Block data and the block timecodes (relative to their cluster)
// are copied unchanged. The result is a normal WebM; its Duration is then set by
// setWebmDuration. Anything unexpected (different timecode scale, a segment that does not start
// with a key frame, an unknown-size element other than Segment/Cluster) makes it return null,
// and the caller falls back to the newest segment alone.
import { readElement } from './webmDuration.js';

const ID = {
  EBML: 0x1a45dfa3,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMECODE_SCALE: 0x2ad7b1,
  TRACKS: 0x1654ae6b,
  CLUSTER: 0x1f43b675,
  TIMECODE: 0xe7,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
  BLOCK: 0xa1,
  REFERENCE_BLOCK: 0xfb,
};
const DEFAULT_TIMECODE_SCALE = 1_000_000; // 1 ms per tick
const MAX_FRAME_GAP_MS = 200;
const DEFAULT_FRAME_GAP_MS = 66; // 15 fps

function readUint(bytes, start, end) {
  let value = 0;
  for (let i = start; i < end; i += 1) value = value * 256 + bytes[i];
  return value;
}

function vintLength(firstByte) {
  for (let length = 1; length <= 8; length += 1) if (firstByte & (0x80 >> (length - 1))) return length;
  return 0;
}

/** Timecode of a Block / SimpleBlock relative to its cluster, and whether it is a key frame. */
function readBlockHeader(bytes, dataStart, dataEnd) {
  const trackLength = vintLength(bytes[dataStart]);
  const at = dataStart + trackLength;
  if (!trackLength || at + 3 > dataEnd) return null;
  let relative = (bytes[at] << 8) | bytes[at + 1];
  if (relative & 0x8000) relative -= 0x10000; // signed 16-bit
  return { relative, keyframe: Boolean(bytes[at + 2] & 0x80) };
}

function idBytes(id) {
  const out = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) out.unshift(rest % 256);
  return Uint8Array.from(out);
}

function sizeBytes(value, length = 8) {
  const out = new Uint8Array(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0] |= 0x80 >> (length - 1);
  return out;
}

function uintElement(id, value) {
  const data = [];
  let rest = Math.max(0, Math.round(value));
  do {
    data.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  } while (rest > 0);
  return [idBytes(id), sizeBytes(data.length, 1), Uint8Array.from(data)];
}

/**
 * Parses one MediaRecorder WebM segment.
 * @returns {null | { header: Uint8Array, info: Uint8Array, tracks: Uint8Array, timecodeScale: number,
 *   clusters: Array<{ timecode: number, children: Uint8Array[] }>, firstBlock: number|null,
 *   lastBlock: number|null, frameGap: number|null, startsWithKeyframe: boolean }}
 */
export function parseWebmSegment(bytes) {
  const ebml = readElement(bytes, 0);
  if (!ebml || ebml.id !== ID.EBML || ebml.end === null || ebml.end > bytes.length) return null;
  const segment = readElement(bytes, ebml.end);
  if (!segment || segment.id !== ID.SEGMENT) return null;
  const segmentEnd = segment.end === null ? bytes.length : Math.min(segment.end, bytes.length);

  const result = {
    header: bytes.subarray(0, ebml.end),
    info: null,
    tracks: null,
    timecodeScale: DEFAULT_TIMECODE_SCALE,
    clusters: [],
    firstBlock: null,
    lastBlock: null,
    frameGap: null,
    startsWithKeyframe: false,
  };
  const blockTimes = [];

  let offset = segment.dataStart;
  while (offset < segmentEnd) {
    const element = readElement(bytes, offset);
    if (!element) break; // truncated tail
    if (element.id === ID.CLUSTER) {
      const clusterEnd = element.end === null ? segmentEnd : Math.min(element.end, segmentEnd);
      const cluster = { timecode: null, children: [] };
      let at = element.dataStart;
      while (at < clusterEnd) {
        const child = readElement(bytes, at);
        if (!child || child.id === ID.CLUSTER) break; // next cluster of a live stream
        if (child.end === null || child.end > clusterEnd) {
          at = clusterEnd; // a block cut off at the end of the file: dropped
          break;
        }
        if (child.id === ID.TIMECODE) {
          cluster.timecode = readUint(bytes, child.dataStart, child.end);
        } else if (child.id === ID.SIMPLE_BLOCK || child.id === ID.BLOCK_GROUP) {
          if (cluster.timecode === null) return null;
          let header = null;
          if (child.id === ID.SIMPLE_BLOCK) header = readBlockHeader(bytes, child.dataStart, child.end);
          else {
            // BlockGroup: a key frame unless it has a ReferenceBlock (it then depends on another frame).
            let block = null;
            let referenced = false;
            for (let inner = child.dataStart; inner < child.end; ) {
              const element = readElement(bytes, inner);
              if (!element || element.end === null || element.end > child.end) return null;
              if (element.id === ID.BLOCK) block = element;
              if (element.id === ID.REFERENCE_BLOCK) referenced = true;
              inner = element.end;
            }
            const blockHeader = block && readBlockHeader(bytes, block.dataStart, block.end);
            if (blockHeader) header = { relative: blockHeader.relative, keyframe: !referenced };
          }
          if (!header) return null;
          const time = cluster.timecode + header.relative;
          if (blockTimes.length === 0) result.startsWithKeyframe = header.keyframe;
          blockTimes.push(time);
          cluster.children.push(bytes.subarray(at, child.end));
        }
        // Other cluster children (Position, PrevSize) hold byte offsets that change: not copied.
        at = child.end;
      }
      if (cluster.children.length) result.clusters.push(cluster);
      offset = element.end === null ? at : clusterEnd;
      continue;
    }
    if (element.end === null) return null; // only Segment and Cluster may have an unknown size
    if (element.id === ID.INFO) {
      result.info = bytes.subarray(offset, element.end);
      let at = element.dataStart;
      while (at < element.end) {
        const child = readElement(bytes, at);
        if (!child || child.end === null) return null;
        if (child.id === ID.TIMECODE_SCALE) result.timecodeScale = readUint(bytes, child.dataStart, child.end);
        at = child.end;
      }
    } else if (element.id === ID.TRACKS) {
      result.tracks = bytes.subarray(offset, element.end);
    }
    // SeekHead, Cues, Tags, Void: positions/metadata of the original file, not copied.
    offset = element.end;
  }

  if (!result.info || !result.tracks) return null;
  if (blockTimes.length) {
    result.firstBlock = Math.min(...blockTimes);
    result.lastBlock = Math.max(...blockTimes);
    // Typical time between frames (median: capture timing jitters), used to place the next segment.
    const sorted = [...new Set(blockTimes)].sort((a, b) => a - b);
    const gaps = sorted.slice(1).map((time, i) => time - sorted[i]).sort((a, b) => a - b);
    result.frameGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
  }
  return result;
}

/**
 * @param {Array<Uint8Array | { bytes: Uint8Array, durationMs?: number }>} segments - consecutive
 *   MediaRecorder WebM files, oldest first. `durationMs` is the time the segment was recorded
 *   for (paused time excluded); when given, each segment is placed at its real start time.
 * @returns {null | { bytes: Uint8Array, durationMs: number, segmentsUsed: number }}
 */
export function concatWebmSegments(segments) {
  const parsed = [];
  for (const item of segments) {
    const { bytes, durationMs } = item instanceof Uint8Array ? { bytes: item, durationMs: undefined } : item;
    // An empty segment (stopped before it produced data) still took time.
    const part = bytes.length === 0 ? { firstBlock: null, clusters: [] } : parseWebmSegment(bytes);
    if (!part) return null;
    if (part.firstBlock !== null && !part.startsWithKeyframe) return null;
    parsed.push({ ...part, recordedMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null });
  }
  // Leading segments without frames show nothing: they are left out. (Tab capture sends a frame
  // only when the page changes, so a segment of a still page can be empty.)
  while (parsed.length && parsed[0].firstBlock === null) parsed.shift();
  if (parsed.length === 0) return null;
  const scale = parsed[0].timecodeScale;
  if (parsed.some((part) => part.firstBlock !== null && part.timecodeScale !== scale)) return null;

  const ticksPerMs = 1_000_000 / scale;
  const defaultGap = Math.round(DEFAULT_FRAME_GAP_MS * ticksPerMs);
  const maxGap = Math.round(MAX_FRAME_GAP_MS * ticksPerMs);

  const out = [parsed[0].header, idBytes(ID.SEGMENT), Uint8Array.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), parsed[0].info, parsed[0].tracks];
  let position = 0; // where the next segment starts, in ticks
  let used = 0;
  for (const part of parsed) {
    // Time the segment really covers: its recorded time (keeps still periods at their real
    // length), but never less than its frames need, so segments never overlap.
    const frameSpan = part.firstBlock === null ? 0 : part.lastBlock - part.firstBlock + Math.min(part.frameGap ?? defaultGap, maxGap);
    const recorded = part.recordedMs === null ? 0 : Math.round(part.recordedMs * ticksPerMs);
    if (part.firstBlock !== null) {
      used += 1;
      const shift = position - part.firstBlock;
      for (const cluster of part.clusters) {
        const timecode = cluster.timecode + shift;
        if (timecode < 0) return null;
        const body = [...uintElement(ID.TIMECODE, timecode), ...cluster.children];
        const length = body.reduce((sum, piece) => sum + piece.length, 0);
        out.push(idBytes(ID.CLUSTER), sizeBytes(length, 8), ...body);
      }
    }
    position += Math.max(frameSpan, recorded);
  }

  const total = out.reduce((sum, piece) => sum + piece.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const piece of out) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return { bytes, durationMs: position / ticksPerMs, segmentsUsed: used };
}
