// The application build a run tested: the QA instance runs the code in the repository's working
// tree, so the build is the backend version plus the git commit, branch and whether there were
// uncommitted changes. Recorded when a run starts. Missing information is recorded as missing.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGit } from '../git/gitClient.js';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** @returns {Promise<{ version: string|null, commitSha: string|null, branch: string|null, uncommittedChanges: number|null, recordedAt: string, problem?: string }>} */
export async function readBuildInfo() {
  const build = { version: null, commitSha: null, branch: null, uncommittedChanges: null, recordedAt: new Date().toISOString() };
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(BACKEND_DIR, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string') build.version = pkg.version.slice(0, 40);
  } catch {
    /* recorded as missing */
  }
  try {
    const [sha, branch, status] = await Promise.all([
      runGit(['rev-parse', 'HEAD']),
      runGit(['branch', '--show-current']),
      runGit(['status', '--porcelain=v1']),
    ]);
    if (/^[0-9a-f]{40}$/.test(sha.trim())) build.commitSha = sha.trim();
    build.branch = branch.trim().slice(0, 200) || null;
    build.uncommittedChanges = status.split('\n').filter(Boolean).length;
  } catch (error) {
    build.problem = `Git information unavailable: ${String(error.message).slice(0, 200)}`;
  }
  return build;
}

/** "1.0.0 · a1b2c3d (feature/x, 3 uncommitted changes)" or "Not recorded". */
export function describeBuild(build) {
  if (!build || (!build.version && !build.commitSha)) return 'Not recorded';
  const parts = [build.version ? `v${build.version}` : null, build.commitSha ? build.commitSha.slice(0, 7) : null].filter(Boolean).join(' · ');
  const details = [build.branch, build.uncommittedChanges ? `${build.uncommittedChanges} uncommitted change(s)` : null].filter(Boolean).join(', ');
  return details ? `${parts} (${details})` : parts;
}
