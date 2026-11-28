// Stores screenshot images as files in the uploads directory.
// (Screenshots will likely stay as files even after PostgreSQL is added;
// the database will store only the file name.)
import fs from 'node:fs/promises';
import path from 'node:path';

const SAFE_FILE_NAME = /^[0-9a-f-]{36}\.(png|jpg)$/;

export function createFileScreenshotStore(screenshotsDir) {
  const resolvePath = (fileName) => {
    if (!SAFE_FILE_NAME.test(fileName)) throw new Error(`Unsafe screenshot file name: ${fileName}`);
    return path.join(screenshotsDir, fileName);
  };

  return {
    directory: screenshotsDir,

    async save(id, buffer, extension) {
      await fs.mkdir(screenshotsDir, { recursive: true });
      const fileName = `${id}.${extension}`;
      await fs.writeFile(resolvePath(fileName), buffer, { flag: 'wx' });
      return { fileName, sizeBytes: buffer.length };
    },

    resolvePath,

    async remove(fileName) {
      // On Windows a file can't be deleted while it is open (e.g. being sent to a
      // browser or scanned by antivirus): "EBUSY". Node retries such errors with a
      // growing delay, but only when `recursive` is set (harmless for a single file).
      await fs.rm(resolvePath(fileName), { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
