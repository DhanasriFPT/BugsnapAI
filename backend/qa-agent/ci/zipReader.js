// A small, strict ZIP reader for GitHub Actions artifacts (which GitHub always delivers as .zip).
//
// Only what artifacts use: stored (0) and deflate (8) entries, no encryption, no ZIP64, no multi-disk.
// Untrusted input: entry names are checked (no absolute paths, no "..", no drive letters, no
// backslashes), and the number of entries, each entry's size and the total size are limited before
// anything is inflated, so a malicious archive cannot write outside its folder or exhaust memory.
import zlib from 'node:zlib';

export class ZipError extends Error {}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export function safeEntryName(name) {
  if (!name || name.length > 300 || name.includes('\\') || name.includes('\0') || /^[A-Za-z]:/.test(name) || name.startsWith('/')) return false;
  return name.split('/').every((part, i, parts) => part !== '..' && part !== '.' && (part !== '' || i === parts.length - 1));
}

/**
 * @param {Buffer} buffer - the whole archive
 * @param {{ maxEntries?: number, maxEntryBytes?: number, maxTotalBytes?: number }} limits
 * @returns {Map<string, Buffer>} file name → contents (folders are left out)
 */
export function readZip(buffer, { maxEntries = 2000, maxEntryBytes = 50 * 1024 * 1024, maxTotalBytes = 200 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new ZipError('Not a ZIP archive.');
  // The end-of-central-directory record is in the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new ZipError('Not a ZIP archive (no end of central directory).');
  const count = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || centralOffset === 0xffffffff) throw new ZipError('ZIP64 archives are not supported.');
  if (count > maxEntries) throw new ZipError(`Too many entries in the archive (${count} > ${maxEntries}).`);
  if (centralOffset + centralSize > buffer.length) throw new ZipError('The ZIP central directory is outside the archive.');

  const files = new Map();
  let total = 0;
  let offset = centralOffset;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new ZipError('Damaged ZIP central directory.');
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue; // folder
    if (!safeEntryName(name)) throw new ZipError(`Unsafe file name in the archive: ${JSON.stringify(name.slice(0, 100))}.`);
    if (flags & 0x1) throw new ZipError('Encrypted ZIP entries are not supported.');
    if (size > maxEntryBytes) throw new ZipError(`${name} is too large (${size} bytes).`);
    total += size;
    if (total > maxTotalBytes) throw new ZipError('The archive is too large once extracted.');

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) throw new ZipError(`Damaged ZIP entry: ${name}.`);
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buffer.length) throw new ZipError(`Damaged ZIP entry: ${name}.`);
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    let content;
    if (method === 0) content = Buffer.from(data);
    else if (method === 8) content = zlib.inflateRawSync(data, { maxOutputLength: Math.max(size, 1) });
    else throw new ZipError(`Unsupported ZIP compression method ${method} (${name}).`);
    if (content.length !== size) throw new ZipError(`Size mismatch in ZIP entry ${name}.`);
    files.set(name, content);
  }
  return files;
}
