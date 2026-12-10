// Checks that an uploaded file really is a WebM video, by reading its EBML structure.
//
// It does not decode frames (that would need a media library such as ffmpeg); it checks what a
// player needs first: an EBML header with DocType "webm", a Segment, a Tracks element with a
// video track and a known video codec, and at least one Cluster of media data. The extension
// also loads every clip into a video element before offering it, so only browser-playable
// files are sent.

const ID = {
  EBML: 0x1a45dfa3,
  DOC_TYPE: 0x4282,
  SEGMENT: 0x18538067,
  INFO: 0x1549a966,
  TIMECODE_SCALE: 0x2ad7b1,
  DURATION: 0x4489,
  TRACKS: 0x1654ae6b,
  TRACK_ENTRY: 0xae,
  TRACK_TYPE: 0x83,
  CODEC_ID: 0x86,
  VIDEO: 0xe0,
  PIXEL_WIDTH: 0xb0,
  PIXEL_HEIGHT: 0xba,
  CLUSTER: 0x1f43b675,
  SIMPLE_BLOCK: 0xa3,
  BLOCK_GROUP: 0xa0,
};

const VIDEO_CODECS = new Set(['V_VP8', 'V_VP9', 'V_AV1']);
const SCAN_LIMIT = 64 * 1024; // the header, Info and Tracks are at the start of the file

function vintLength(firstByte) {
  for (let length = 1; length <= 8; length += 1) if (firstByte & (0x80 >> (length - 1))) return length;
  return 0;
}

function readElement(bytes, offset, limit) {
  if (offset >= limit) return null;
  const idLength = vintLength(bytes[offset]);
  if (!idLength || idLength > 4 || offset + idLength > limit) return null;
  let id = 0;
  for (let i = 0; i < idLength; i += 1) id = id * 256 + bytes[offset + i];
  const sizeAt = offset + idLength;
  if (sizeAt >= limit) return null;
  const sizeLength = vintLength(bytes[sizeAt]);
  if (!sizeLength || sizeAt + sizeLength > limit) return null;
  let size = bytes[sizeAt] & (0xff >> sizeLength);
  let unknown = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i += 1) {
    size = size * 256 + bytes[sizeAt + i];
    if (bytes[sizeAt + i] !== 0xff) unknown = false;
  }
  const dataStart = sizeAt + sizeLength;
  return { id, dataStart, end: unknown ? null : dataStart + size, size };
}

function children(bytes, start, end) {
  const list = [];
  for (let at = start; at < end; ) {
    const element = readElement(bytes, at, end);
    if (!element || element.end === null || element.end > end) break;
    list.push(element);
    at = element.end;
  }
  return list;
}

const readUint = (bytes, el) => {
  let value = 0;
  for (let i = el.dataStart; i < el.end; i += 1) value = value * 256 + bytes[i];
  return value;
};
const readString = (bytes, el) => Buffer.from(bytes.subarray(el.dataStart, el.end)).toString('latin1').replace(/\0+$/, '');
function readFloat(bytes, el) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + el.dataStart, el.end - el.dataStart);
  if (el.size === 8) return view.getFloat64(0);
  if (el.size === 4) return view.getFloat32(0);
  return null;
}

/**
 * @param {Buffer} buffer
 * @returns {{ ok: true, codec: string, width: number|null, height: number|null, durationMs: number|null }
 *         | { ok: false, reason: string }}
 */
export function inspectWebm(buffer) {
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length);
  const fail = (reason) => ({ ok: false, reason });
  const header = readElement(bytes, 0, bytes.length);
  if (!header || header.id !== ID.EBML || header.end === null) return fail('it is not a WebM file (no EBML header)');
  const docType = children(bytes, header.dataStart, header.end).find((el) => el.id === ID.DOC_TYPE);
  if (!docType || readString(bytes, docType) !== 'webm') return fail('it is not a WebM file (wrong document type)');

  const segment = readElement(bytes, header.end, bytes.length);
  if (!segment || segment.id !== ID.SEGMENT) return fail('the video has no Segment');
  const segmentEnd = segment.end === null ? bytes.length : Math.min(segment.end, bytes.length);

  let tracks = null;
  let info = null;
  let hasCluster = false;
  const scanEnd = Math.min(segmentEnd, segment.dataStart + SCAN_LIMIT);
  for (let at = segment.dataStart; at < segmentEnd; ) {
    const element = readElement(bytes, at, segmentEnd);
    if (!element) break;
    if (element.id === ID.CLUSTER) {
      // Media data must follow the header: the first Cluster needs one complete frame block.
      const clusterEnd = element.end === null ? bytes.length : Math.min(element.end, bytes.length);
      for (let inner = element.dataStart; inner < clusterEnd; ) {
        const child = readElement(bytes, inner, clusterEnd);
        if (!child || child.end === null || child.end > clusterEnd) break;
        if (child.id === ID.SIMPLE_BLOCK || child.id === ID.BLOCK_GROUP) {
          hasCluster = child.size > 4;
          break;
        }
        inner = child.end;
      }
      break;
    }
    if (element.end === null || element.end > segmentEnd) break;
    if (element.id === ID.TRACKS) tracks = element;
    if (element.id === ID.INFO) info = element;
    at = element.end;
    if (at > scanEnd && tracks) break;
  }
  if (!tracks) return fail('the video has no track list');

  let video = null;
  for (const entry of children(bytes, tracks.dataStart, tracks.end).filter((el) => el.id === ID.TRACK_ENTRY)) {
    const fields = children(bytes, entry.dataStart, entry.end);
    const type = fields.find((el) => el.id === ID.TRACK_TYPE);
    const codec = fields.find((el) => el.id === ID.CODEC_ID);
    if (type && readUint(bytes, type) === 1 && codec) {
      const settings = fields.find((el) => el.id === ID.VIDEO);
      const dims = settings ? children(bytes, settings.dataStart, settings.end) : [];
      const width = dims.find((el) => el.id === ID.PIXEL_WIDTH);
      const height = dims.find((el) => el.id === ID.PIXEL_HEIGHT);
      video = { codec: readString(bytes, codec), width: width ? readUint(bytes, width) : null, height: height ? readUint(bytes, height) : null };
      break;
    }
  }
  if (!video) return fail('the file has no video track');
  if (!VIDEO_CODECS.has(video.codec)) return fail(`the video codec ${video.codec} is not supported`);
  if (!hasCluster) return fail('the video has no picture data');

  let durationMs = null;
  if (info) {
    const fields = children(bytes, info.dataStart, info.end);
    const scaleEl = fields.find((el) => el.id === ID.TIMECODE_SCALE);
    const durationEl = fields.find((el) => el.id === ID.DURATION);
    const scale = scaleEl ? readUint(bytes, scaleEl) : 1_000_000;
    const ticks = durationEl ? readFloat(bytes, durationEl) : null;
    if (Number.isFinite(ticks) && ticks > 0) durationMs = Math.round((ticks * scale) / 1_000_000);
  }
  return { ok: true, ...video, durationMs };
}
