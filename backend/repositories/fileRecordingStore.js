// Stores Instant Replay videos as files in uploads/recordings (like screenshots: the database
// keeps only the file name and metadata, never the video itself).
import fs from 'node:fs/promises';
import path from 'node:path';

const SAFE_FILE_NAME = /^[0-9a-f-]{36}\.webm$/;

export function createFileRecordingStore(recordingsDir) {
  const resolvePath = (fileName) => {
    if (!SAFE_FILE_NAME.test(fileName)) throw new Error(`Unsafe recording file name: ${fileName}`);
    return path.join(recordingsDir, fileName);
  };

  return {
    directory: recordingsDir,

    /** Writes the complete upload; the name is new, so an existing file is never overwritten. */
    async save(id, buffer) {
      await fs.mkdir(recordingsDir, { recursive: true });
      const fileName = `${id}.webm`;
      await fs.writeFile(resolvePath(fileName), buffer, { flag: 'wx' });
      return { fileName, sizeBytes: buffer.length };
    },

    resolvePath,

    async remove(fileName) {
      // Retries cover Windows "EBUSY" while the file is being streamed or scanned.
      await fs.rm(resolvePath(fileName), { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
