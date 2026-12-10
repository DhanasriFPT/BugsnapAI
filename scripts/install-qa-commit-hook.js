#!/usr/bin/env node
// Adds (or with --uninstall removes) the BugSnap QA Agent step in this repository's git post-commit
// hook. After each commit the step runs scripts/qa-commit-trigger.js, which asks the local backend to
// run the related tests that are already approved and automated.
//
//   npm run qa:hook:install     add the step (running it again changes nothing)
//   npm run qa:hook:uninstall   remove only the BugSnap step
//
// Other tools' hook commands are kept: the step is a marked block of its own, placed before the
// hook's final "exit" line (if any) so it still runs. core.hooksPath is not changed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BEGIN = '# >>> BugSnap QA Agent commit trigger >>>';
export const END = '# <<< BugSnap QA Agent commit trigger <<<';

/** The hook lines for a repository at repoRoot (forward slashes: the hook runs in git's sh). */
export function hookBlock(repoRoot) {
  const script = `${repoRoot.replace(/\\/g, '/')}/scripts/qa-commit-trigger.js`;
  return [
    BEGIN,
    '# Runs the related, already approved BugSnap QA tests after each commit. It never fails the commit.',
    '# Remove with "npm run qa:hook:uninstall". Skip one commit with: BUGSNAP_SKIP_QA=1 git commit ...',
    `node "${script}" || true`,
    END,
  ].join('\n');
}

/** Hook text without the BugSnap block (and without the blank line left behind). */
export function removeBlock(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === BEGIN);
  if (start === -1) return text;
  const endOffset = lines.slice(start).findIndex((line) => line.trim() === END);
  if (endOffset === -1) throw new Error(`The hook has "${BEGIN}" without "${END}": fix it by hand.`);
  let end = start + endOffset;
  // The blank line that separated the block from the line after it.
  if (lines[end + 1] === '' && end + 2 < lines.length) end += 1;
  lines.splice(start, end - start + 1);
  return lines.join(eol);
}

/**
 * Hook text with the BugSnap block, replacing an older copy of it. The block goes before the final
 * "exit" line (a hook that ends with "exit 0" would otherwise never reach it), else at the end.
 * A missing hook becomes a new sh script.
 */
export function addBlock(text, block) {
  if (!text || !text.trim()) return `#!/bin/sh\n${block}\n`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = removeBlock(text).split(/\r?\n/);
  const blockLines = block.split('\n');
  // The last line with content: an "exit" there ends the hook.
  let last = lines.length - 1;
  while (last >= 0 && (lines[last].trim() === '' || lines[last].trim().startsWith('#'))) last -= 1;
  if (last > 0 && /^exit\b/.test(lines[last].trim())) {
    lines.splice(last, 0, ...blockLines, '');
  } else {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(...blockLines, '');
  }
  return lines.join(eol);
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

function main() {
  const uninstall = process.argv.includes('--uninstall');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = git(['rev-parse', '--show-toplevel'], here);
  // Respects core.hooksPath if another tool set one.
  const hookPath = path.resolve(repoRoot, git(['rev-parse', '--git-path', 'hooks/post-commit'], repoRoot));
  const current = fs.existsSync(hookPath) ? fs.readFileSync(hookPath, 'utf8') : '';

  if (uninstall) {
    if (!current.includes(BEGIN)) return console.log(`The BugSnap QA step is not in ${hookPath}: nothing to remove.`);
    fs.writeFileSync(hookPath, removeBlock(current));
    return console.log(`Removed the BugSnap QA step from ${hookPath}. Other hook commands were kept.`);
  }

  const next = addBlock(current, hookBlock(repoRoot));
  if (next === current) return console.log(`The BugSnap QA step is already in ${hookPath}.`);
  fs.mkdirSync(path.dirname(hookPath), { recursive: true });
  fs.writeFileSync(hookPath, next, { mode: 0o755 });
  fs.chmodSync(hookPath, 0o755);
  console.log(`${current ? 'Added the BugSnap QA step to' : 'Created'} ${hookPath}.`);
  console.log('After each commit, the backend (npm run dev:backend) runs the related approved tests.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Could not change the post-commit hook: ${error.message}`);
    process.exit(1);
  }
}
