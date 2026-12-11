// Read-only access to the git repository the QA Agent analyses (config.qaAgent.repoDir).
//
// Security:
//  - git runs with execFile (no shell) and a fixed list of arguments.
//  - Branch names / commit ids typed in the dashboard are checked against a strict pattern,
//    then resolved to a full commit SHA with "rev-parse --verify --end-of-options"; only the
//    SHA is used afterwards. A value can therefore never become a git option or a shell command.
//  - Only read commands are used (log, show, diff, diff-tree, status, ls-files, rev-parse, for-each-ref).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import config from '../../config/env.js';
import { AppError, ValidationError } from '../../utils/errors.js';

export const MAX_CHANGED_FILES = 500;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
// Branch names, tags, short/long SHAs and simple ancestry (HEAD~2, main^). No "..", no leading "-".
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}(?:[~^][0-9]{0,3})*$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

class GitUnavailableError extends AppError {
  constructor(message, logMessage) {
    super(503, message, undefined, { code: 'GIT_UNAVAILABLE', logMessage });
  }
}

function repoDir() {
  return config.qaAgent.repoDir;
}

/** Runs one git command in the repository. @returns {Promise<string>} stdout */
export function runGit(args) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', ...args],
      {
        cwd: repoDir(),
        timeout: config.qaAgent.gitTimeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        // Never ask for credentials; don't take the index lock for "status".
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        const detail = String(stderr || error.message).split('\n')[0].slice(0, 300);
        if (error.code === 'ENOENT') {
          return reject(new GitUnavailableError('Git is not installed or not on the PATH of the backend.', detail));
        }
        if (error.killed) {
          return reject(new GitUnavailableError('Git took too long to answer.', `git ${args[0]} timed out`));
        }
        const failure = new Error(detail);
        failure.gitExitCode = error.code;
        return reject(failure);
      }
    );
  });
}

/** Checks a branch/commit typed by a user and resolves it to a full commit SHA. */
export async function resolveCommit(ref, field) {
  if (typeof ref !== 'string' || !REF_PATTERN.test(ref.trim()) || ref.includes('..')) {
    throw new ValidationError([{ field, message: 'Enter a branch name or commit ID (letters, digits, . _ / - only).' }]);
  }
  try {
    const sha = (await runGit(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref.trim()}^{commit}`])).trim();
    if (!SHA_PATTERN.test(sha)) throw new Error('not a commit');
    return sha;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new ValidationError([{ field, message: `"${ref.trim()}" is not a branch or commit in this repository.` }]);
  }
}

/** Is repoDir a git work tree? Throws GIT_UNAVAILABLE with a clear message otherwise. */
async function assertRepository() {
  if (!fs.existsSync(repoDir())) {
    throw new GitUnavailableError('The QA Agent repository folder does not exist. Check QA_AGENT_REPO_DIR in backend/.env.');
  }
  try {
    await runGit(['rev-parse', '--is-inside-work-tree']);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new GitUnavailableError('The QA Agent repository folder is not a git repository. Check QA_AGENT_REPO_DIR in backend/.env.', error.message);
  }
}

const FIELD_SEPARATOR = '\x1f';

function parseCommits(output) {
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, shortSha, subject, author, date] = line.split(FIELD_SEPARATOR);
      return { sha, shortSha, subject, author, date };
    });
}

/** Repository overview for the dashboard: branches, recent commits, uncommitted change count. */
export async function getRepositoryStatus() {
  await assertRepository();
  const [branch, head, refs, log, status] = await Promise.all([
    runGit(['branch', '--show-current']),
    runGit(['rev-parse', 'HEAD']).catch(() => ''),
    runGit(['for-each-ref', '--format=%(refname:short)', '--count=200', 'refs/heads', 'refs/remotes']),
    runGit(['log', '-n', '30', `--format=%H${FIELD_SEPARATOR}%h${FIELD_SEPARATOR}%s${FIELD_SEPARATOR}%an${FIELD_SEPARATOR}%aI`]).catch(() => ''),
    runGit(['status', '--porcelain=v1', '-uall']),
  ]);
  return {
    available: true,
    repository: path.basename(repoDir()),
    currentBranch: branch.trim() || null,
    headSha: head.trim() || null,
    branches: refs.split('\n').map((ref) => ref.trim()).filter((ref) => ref && !ref.endsWith('/HEAD')),
    recentCommits: parseCommits(log),
    uncommittedChanges: status.split('\n').filter(Boolean).length,
  };
}

// "M", "A", "D", "R087", "C100", "T" → readable status.
function statusName(code) {
  const letter = code[0];
  return { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-changed' }[letter] || 'modified';
}

/** Parses "--name-status -z" output. */
export function parseNameStatus(output) {
  const parts = output.split('\0').filter((part) => part !== '');
  const files = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i];
    if (code.startsWith('R') || code.startsWith('C')) {
      files.push({ path: parts[i + 2], previousPath: parts[i + 1], status: statusName(code) });
      i += 3;
    } else {
      files.push({ path: parts[i + 1], status: statusName(code) });
      i += 2;
    }
  }
  return files.filter((file) => file.path);
}

/** Parses "--numstat -z" output into { path → { additions, deletions } } ("-" for binary = null). */
export function parseNumstat(output) {
  const stats = new Map();
  const parts = output.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i].replace(/^\n/, ''));
    if (!match) continue;
    let filePath = match[3];
    if (filePath === '') {
      // Rename: the old and new paths follow as separate entries.
      filePath = parts[i + 2];
      i += 2;
    }
    stats.set(filePath, {
      additions: match[1] === '-' ? null : Number(match[1]),
      deletions: match[2] === '-' ? null : Number(match[2]),
    });
  }
  return stats;
}

function mergeStats(files, stats) {
  return files.slice(0, MAX_CHANGED_FILES).map((file) => ({
    ...file,
    additions: stats.get(file.path)?.additions ?? null,
    deletions: stats.get(file.path)?.deletions ?? null,
  }));
}

/** Files changed by one commit, plus its message. */
export async function diffCommit(ref) {
  await assertRepository();
  const sha = await resolveCommit(ref, 'commit');
  const [nameStatus, numstat, info] = await Promise.all([
    runGit(['diff-tree', '--root', '--no-commit-id', '-r', '-M', '--name-status', '-z', sha]),
    runGit(['diff-tree', '--root', '--no-commit-id', '-r', '-M', '--numstat', '-z', sha]),
    runGit(['log', '-1', `--format=%h${FIELD_SEPARATOR}%s${FIELD_SEPARATOR}%b${FIELD_SEPARATOR}%an${FIELD_SEPARATOR}%aI`, sha]),
  ]);
  const [shortSha, subject, body, author, date] = info.replace(/\n$/, '').split(FIELD_SEPARATOR);
  const files = parseNameStatus(nameStatus);
  return {
    gitRef: { commit: sha, shortSha },
    files: mergeStats(files, parseNumstat(numstat)),
    totalFiles: files.length,
    commits: [{ sha, shortSha, subject, body: (body || '').trim(), author, date }],
  };
}

/**
 * The text changes of one commit, for the AI to infer what the change does (fully automatic mode).
 * Files that say nothing about behaviour or may hold secrets are left out; each file and the whole
 * patch are size-limited. The caller still redacts the text before it leaves the machine.
 * @param {string} sha - a full commit SHA (from resolveCommit)
 * @returns {Promise<{ files: Array<{ path: string, patch: string, truncated: boolean }>, omitted: string[], truncated: boolean }>}
 */
export async function commitPatch(sha, { maxPerFile = 4000, maxTotal = 30_000 } = {}) {
  if (!SHA_PATTERN.test(sha)) throw new ValidationError([{ field: 'commit', message: 'A full commit ID is required.' }]);
  await assertRepository();
  const output = await runGit(['show', '--format=', '--no-color', '--no-ext-diff', '--unified=2', '--find-renames', sha]);
  return splitPatch(output, { maxPerFile, maxTotal });
}

// Never sent to the AI: secrets, key material, lock files, generated or binary content.
const PATCH_EXCLUDED = [
  /(^|\/)\.env(\.|$)/i, /\.(pem|key|p12|pfx|crt|cer|keystore|jks)$/i, /(^|\/)(id_rsa|id_ed25519)/i, /secret/i, /credential/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i, /\.(min\.js|map|lock)$/i,
  /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|webm|mp4|woff2?|ttf|xlsx|docx)$/i, /(^|\/)(dist|build|node_modules)\//,
];

/** Splits "git show" output into per-file patches with limits. Pure: exported for tests. */
export function splitPatch(output, { maxPerFile = 4000, maxTotal = 30_000 } = {}) {
  const files = [];
  const omitted = [];
  let total = 0;
  let truncated = false;
  for (const chunk of output.split(/^(?=diff --git )/m)) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    if (!header) continue;
    const filePath = header[2];
    if (PATCH_EXCLUDED.some((pattern) => pattern.test(filePath)) || /^Binary files /m.test(chunk)) {
      omitted.push(filePath);
      continue;
    }
    // Only the changed lines and their context, not git's index/mode lines.
    const hunk = chunk.indexOf('\n@@');
    const body = hunk === -1 ? '' : chunk.slice(hunk + 1).trimEnd();
    if (!body) continue;
    if (total >= maxTotal) {
      omitted.push(filePath);
      truncated = true;
      continue;
    }
    const room = Math.min(maxPerFile, maxTotal - total);
    const patch = body.length > room ? `${body.slice(0, room)}\n… (cut)` : body;
    if (body.length > room) truncated = true;
    total += patch.length;
    files.push({ path: filePath, patch, truncated: body.length > room });
  }
  return { files, omitted, truncated };
}

/** Files changed on head since it split from base (like a pull request: base...head). */
export async function diffBranches(baseRef, headRef) {
  await assertRepository();
  const [base, head] = await Promise.all([resolveCommit(baseRef, 'base'), resolveCommit(headRef, 'head')]);
  let mergeBase;
  try {
    mergeBase = (await runGit(['merge-base', base, head])).trim();
  } catch {
    throw new ValidationError([{ field: 'base', message: 'These two branches have no common history to compare.' }]);
  }
  const [nameStatus, numstat, log] = await Promise.all([
    runGit(['diff', '-M', '--name-status', '-z', mergeBase, head]),
    runGit(['diff', '-M', '--numstat', '-z', mergeBase, head]),
    runGit(['log', '-n', '50', `--format=%H${FIELD_SEPARATOR}%h${FIELD_SEPARATOR}%s${FIELD_SEPARATOR}%an${FIELD_SEPARATOR}%aI`, `${mergeBase}..${head}`]),
  ]);
  const files = parseNameStatus(nameStatus);
  return {
    gitRef: { base: baseRef.trim(), head: headRef.trim(), baseSha: base, headSha: head, mergeBase },
    files: mergeStats(files, parseNumstat(numstat)),
    totalFiles: files.length,
    commits: parseCommits(log),
  };
}

/** Uncommitted changes in the working tree (staged, unstaged and new files). */
export async function diffWorkingTree() {
  await assertRepository();
  const [status, numstat, head] = await Promise.all([
    runGit(['status', '--porcelain=v1', '-z', '-uall']),
    runGit(['diff', 'HEAD', '-M', '--numstat', '-z']).catch(() => ''),
    runGit(['rev-parse', 'HEAD']).catch(() => ''),
  ]);
  const entries = status.split('\0').filter(Boolean);
  const files = [];
  for (let i = 0; i < entries.length; i += 1) {
    const code = entries[i].slice(0, 2);
    const filePath = entries[i].slice(3);
    if (code.includes('R') || code.includes('C')) {
      files.push({ path: filePath, previousPath: entries[i + 1], status: 'renamed' });
      i += 1;
    } else if (code === '??' || code.includes('A')) {
      files.push({ path: filePath, status: 'added' });
    } else if (code.includes('D')) {
      files.push({ path: filePath, status: 'deleted' });
    } else {
      files.push({ path: filePath, status: 'modified' });
    }
  }
  return {
    gitRef: { workingTree: true, headSha: head.trim() || null },
    files: mergeStats(files, parseNumstat(numstat)),
    totalFiles: files.length,
    commits: [],
  };
}

/** Tracked and untracked (not ignored) files of the repository: what the analyzer may read. */
export async function listRepositoryFiles() {
  const output = await runGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  return [...new Set(output.split('\0').filter(Boolean))];
}

/** Reads a repository file as text, refusing anything outside the repository folder. */
export function readRepositoryFile(relativePath) {
  const root = path.resolve(repoDir());
  const absolute = path.resolve(root, relativePath);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return null;
  try {
    const stat = fs.statSync(absolute);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
    return fs.readFileSync(absolute, 'utf8');
  } catch {
    return null;
  }
}
