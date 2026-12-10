// Adds the Duration to a WebM file made by MediaRecorder.
//
// MediaRecorder writes WebM as a live stream: the Segment Info has no Duration, so players show
// an unknown length and cannot seek well. This rewrites only the Segment Info element (adding or
// overwriting Duration) and copies every other byte unchanged. If the file has a layout this
// does not handle safely (a SeekHead or Cues whose byte positions would move, an unexpected
// structure), it returns null and the original file is used as it is.

const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, INFO: 0x1549a966, TIMECODE_SCALE: 0x2ad7b1, DURATION: 0x4489, SEEK_HEAD: 0x114d9b74, CUES: 0x1c53bb6b, CLUSTER: 0x1f43b675 };

function vintLength(firstByte) {
  for (let length = 1; length <= 8; length += 1) {
    if (firstByte & (0x80 >> (length - 1))) return length;
  }
  return 0;
}

/** Element ID (marker bits kept) at `offset`. */
export function readId(bytes, offset) {
  const length = vintLength(bytes[offset]);
  if (!length || length > 4 || offset + length > bytes.length) return null;
  let value = 0;
  for (let i = 0; i < length; i += 1) value = value * 256 + bytes[offset + i];
  return { value, length };
}

/** Element data size at `offset`; `unknown` for the all-ones "unknown size" (live streams). */
export function readSize(bytes, offset) {
  const length = vintLength(bytes[offset]);
  if (!length || offset + length > bytes.length) return null;
  let value = bytes[offset] & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i += 1) {
    value = value * 256 + bytes[offset + i];
    if (bytes[offset + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: allOnes };
}

/** Header of the element at `offset`: { id, dataStart, size, end } (end is null for unknown sizes). */
export function readElement(bytes, offset) {
  const id = readId(bytes, offset);
  if (!id) return null;
  const size = readSize(bytes, offset + id.length);
  if (!size) return null;
  const dataStart = offset + id.length + size.length;
  return { id: id.value, dataStart, size: size.value, end: size.unknown ? null : dataStart + size.value };
}

function encodeSize(value, length) {
  if (value >= 2 ** (7 * length) - 1) return null; // all-ones is reserved for "unknown"
  const out = new Uint8Array(length);
  let rest = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  out[0] |= 0x80 >> (length - 1);
  return out;
}

function readUint(bytes, start, end) {
  let value = 0;
  for (let i = start; i < end; i += 1) value = value * 256 + bytes[i];
  return value;
}

/**
 * @param {Uint8Array} bytes - a complete WebM file
 * @param {number} durationMs
 * @returns {Uint8Array | null} the file with its Duration set, or null when it cannot be done safely
 */
export function setWebmDuration(bytes, durationMs) {
  if (!(durationMs > 0) || !Number.isFinite(durationMs)) return null;
  const header = readElement(bytes, 0);
  if (!header || header.id !== ID.EBML || header.end === null) return null;
  const segment = readElement(bytes, header.end);
  if (!segment || segment.id !== ID.SEGMENT) return null;

  // Find Info before the first Cluster; refuse files with byte-position indexes.
  let offset = segment.dataStart;
  let info = null;
  while (offset < bytes.length) {
    const element = readElement(bytes, offset);
    if (!element || element.end === null) return null;
    if (element.id === ID.SEEK_HEAD || element.id === ID.CUES) return null;
    if (element.id === ID.INFO) {
      info = { ...element, start: offset };
      break;
    }
    if (element.id === ID.CLUSTER) return null;
    offset = element.end;
  }
  if (!info || info.end > bytes.length) return null;

  let timecodeScale = 1_000_000;
  let existingDuration = null;
  for (let at = info.dataStart; at < info.end; ) {
    const child = readElement(bytes, at);
    if (!child || child.end === null || child.end > info.end) return null;
    if (child.id === ID.TIMECODE_SCALE) timecodeScale = readUint(bytes, child.dataStart, child.end) || timecodeScale;
    if (child.id === ID.DURATION) existingDuration = child;
    at = child.end;
  }
  const ticks = (durationMs * 1_000_000) / timecodeScale;

  const out = bytes.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  if (existingDuration) {
    // Overwrite in place: same size, nothing moves.
    if (existingDuration.size === 8) view.setFloat64(existingDuration.dataStart, ticks);
    else if (existingDuration.size === 4) view.setFloat32(existingDuration.dataStart, ticks);
    else return null;
    return out;
  }

  // Add Duration (ID 0x4489, size 8, float64) at the end of Info.
  const duration = new Uint8Array(11);
  duration.set([0x44, 0x89, 0x88]);
  new DataView(duration.buffer).setFloat64(3, ticks);
  const infoIdLength = readId(bytes, info.start).length;
  const oldSizeLength = info.dataStart - info.start - infoIdLength;
  const newSize = encodeSize(info.size + duration.length, oldSizeLength) ?? encodeSize(info.size + duration.length, 8);
  if (!newSize) return null;
  const delta = duration.length + newSize.length - oldSizeLength;

  // A Segment with a known size must grow by the same amount (keeping its size's byte length).
  const segmentIdLength = readId(bytes, header.end).length;
  const segmentSizeLength = segment.dataStart - header.end - segmentIdLength;
  let segmentSize = null;
  if (segment.end !== null) {
    segmentSize = encodeSize(segment.size + delta, segmentSizeLength);
    if (!segmentSize) return null;
  }

  const result = new Uint8Array(bytes.length + delta);
  let w = 0;
  const copy = (part) => {
    result.set(part, w);
    w += part.length;
  };
  copy(bytes.subarray(0, header.end + segmentIdLength));
  copy(segmentSize ?? bytes.subarray(header.end + segmentIdLength, segment.dataStart));
  copy(bytes.subarray(segment.dataStart, info.start + infoIdLength));
  copy(newSize);
  copy(bytes.subarray(info.dataStart, info.end));
  copy(duration);
  copy(bytes.subarray(info.end));
  return result;
}
