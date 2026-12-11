#!/usr/bin/env node
// Called by the git post-commit hook (install it with "npm run qa:hook:install").
//
// Sends the new commit's ID to the local BugSnap AI backend, which then runs the related test cases
// that are already approved and automated, and takes the commit through the agent: fully automatically
// (QA_AGENT_AUTONOMOUS) or with a person's approvals (docs/QA_AGENT.md, "Automatic runs after a commit").
// It never blocks or fails a commit: whatever happens, it prints one line and exits with 0.
//
// Settings (environment variables):
//   BUGSNAP_QA_URL   backend address (default http://localhost:5000)
//   BUGSNAP_SKIP_QA  1 = do nothing for this commit (e.g. BUGSNAP_SKIP_QA=1 git commit ...)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const TIMEOUT_MS = 3000;
const prefix = '[BugSnap QA]';

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
}

// A rebase, cherry-pick or merge in progress creates commits that are not new work of their own.
function operationInProgress() {
  const markers = { 'rebase-merge': 'rebase', 'rebase-apply': 'rebase', CHERRY_PICK_HEAD: 'cherry-pick', MERGE_HEAD: 'merge', REVERT_HEAD: 'revert' };
  for (const [name, operation] of Object.entries(markers)) {
    try {
      if (fs.existsSync(git('rev-parse', '--git-path', name))) return operation;
    } catch {
      // ignore: treat as not in progress
    }
  }
  return null;
}

async function main() {
  if (process.env.BUGSNAP_SKIP_QA === '1') return console.log(`${prefix} Skipped (BUGSNAP_SKIP_QA=1).`);
  const operation = operationInProgress();
  if (operation) return console.log(`${prefix} Skipped: ${operation} in progress.`);

  const commit = git('rev-parse', 'HEAD');
  let branch = null;
  try {
    branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  } catch {
    // detached HEAD: no branch
  }

  const base = (process.env.BUGSNAP_QA_URL || 'http://localhost:5000').replace(/\/+$/, '');
  let response;
  try {
    response = await fetch(`${base}/api/qa-agent/commit-trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commit, branch }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return console.log(`${prefix} Backend not reachable at ${base}: no tests ran for ${commit.slice(0, 7)}. Start it with "npm run dev:backend".`);
  }
  const body = await response.json().catch(() => ({}));
  if (response.ok) {
    if (body.duplicate) return console.log(`${prefix} ${body.triggerKey} already received this commit (${body.status}): nothing new to do.`);
    return console.log(
      `${prefix} ${body.triggerKey} sent: the QA Agent analyses and tests this commit in the background. See the AI QA Agent overview.`
    );
  }
  console.log(`${prefix} Not sent (${response.status}): ${body.error?.message || 'the backend refused the request'}`);
}

main()
  .catch((error) => console.log(`${prefix} Could not send the commit: ${error.message}`))
  .finally(() => process.exit(0));
