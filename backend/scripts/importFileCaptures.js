// npm run db:import-files
//
// Copies Milestone 3-4 captures (JSON files in backend/data/captures) into
// PostgreSQL. Screenshots are NOT moved: they stay in backend/uploads/screenshots
// and the database stores the same file name, so existing references keep working.
//
// Safe to run more than once: captures that are already in the database are skipped.
// The JSON files are left untouched; delete backend/data yourself once you have
// checked the dashboard.
//
// Logging: only file names, IDs and reasons are printed, never bug content.
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../config/env.js';
import { databaseLabel, closePool } from '../db/pool.js';
import { captureRepository, screenshotStore } from '../repositories/index.js';
import { CAPTURE_STATUSES, CAPTURE_STATUS } from '../constants/captureStatus.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOT_INCLUDED = { included: false, status: 'not-included', note: '', droppedCount: 0, items: [] };

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** @returns {string | null} why the record can't be imported, or null if it is fine */
async function findProblem(record, fileName) {
  if (!record || typeof record !== 'object') return 'not a JSON object';
  if (!UUID_PATTERN.test(record.id ?? '')) return 'missing or invalid id';
  if (`${record.id}.json` !== fileName) return 'file name does not match id';
  if (!isText(record.title)) return 'missing title';
  if (!isText(record.description)) return 'missing description';
  if (!/^https?:\/\//.test(record.page?.url ?? '')) return 'missing or invalid page URL';
  if (!isDate(record.capturedAt)) return 'missing or invalid capturedAt';
  if (!['image/png', 'image/jpeg'].includes(record.screenshot?.mimeType)) return 'invalid screenshot type';
  try {
    // Throws for unsafe names such as "../x.png".
    const filePath = screenshotStore.resolvePath(record.screenshot.fileName);
    await fs.access(filePath);
  } catch {
    return 'screenshot file missing or unsafe';
  }
  return null;
}

function toRecord(record) {
  return {
    id: record.id,
    status: CAPTURE_STATUSES.includes(record.status) ? record.status : CAPTURE_STATUS.DRAFT,
    title: record.title.trim(),
    description: record.description.trim(),
    expectedResult: record.expectedResult ?? '',
    actualResult: record.actualResult ?? '',
    page: { url: record.page.url, title: record.page.title ?? '' },
    capturedAt: record.capturedAt,
    environment: record.environment && typeof record.environment === 'object' ? record.environment : {},
    jsErrors: Array.isArray(record.jsErrors?.items) ? record.jsErrors : NOT_INCLUDED,
    screenshot: {
      fileName: record.screenshot.fileName,
      mimeType: record.screenshot.mimeType,
      sizeBytes: record.screenshot.sizeBytes,
    },
    createdAt: isDate(record.createdAt) ? record.createdAt : record.capturedAt, // keep the original save time
  };
}

async function main() {
  const sourceDir = path.join(config.storage.legacyDataDir, 'captures');
  let fileNames;
  try {
    fileNames = (await fs.readdir(sourceDir)).filter((name) => name.endsWith('.json')).sort();
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.log(`[BugSnap AI] Nothing to import: ${sourceDir} does not exist.`);
      return { imported: 0, skipped: 0, failed: 0 };
    }
    throw error;
  }

  console.log(`[BugSnap AI] Importing ${fileNames.length} file(s) from ${sourceDir} into ${databaseLabel}`);
  const counts = { imported: 0, skipped: 0, failed: 0 };

  for (const fileName of fileNames) {
    let record;
    try {
      record = JSON.parse(await fs.readFile(path.join(sourceDir, fileName), 'utf8'));
    } catch {
      console.log(`  FAILED   ${fileName}: not valid JSON`);
      counts.failed += 1;
      continue;
    }

    const problem = await findProblem(record, fileName);
    if (problem) {
      console.log(`  FAILED   ${fileName}: ${problem}`);
      counts.failed += 1;
      continue;
    }

    if (await captureRepository.findById(record.id)) {
      console.log(`  SKIPPED  ${record.id}: already in the database`);
      counts.skipped += 1;
      continue;
    }

    try {
      await captureRepository.create(toRecord(record));
      console.log(`  IMPORTED ${record.id}`);
      counts.imported += 1;
    } catch (error) {
      console.log(`  FAILED   ${fileName}: ${error.message}`);
      counts.failed += 1;
    }
  }

  console.log(`[BugSnap AI] Done: ${counts.imported} imported, ${counts.skipped} skipped, ${counts.failed} failed.`);
  return counts;
}

try {
  const counts = await main();
  if (counts.failed > 0) process.exitCode = 1;
} catch (error) {
  console.error(`[BugSnap AI] Import failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
