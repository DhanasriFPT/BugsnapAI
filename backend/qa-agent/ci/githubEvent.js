// CI/CD: what a GitHub Actions event asks the QA Agent to test.
//
// Pure functions (no git, no network, no config): given the event name, the event payload GitHub
// writes to GITHUB_EVENT_PATH and the GITHUB_* variables, work out
//   - the trigger (push to a feature branch, pull request opened/updated, merge into the development
//     or main branch, manual run, nightly schedule),
//   - the scope mode that decides which approved tests run, and
//   - the git revisions to compare (the backend resolves them and falls back safely, see qaCiService).
//
// Everything in the payload is untrusted text written by people (branch names, commit messages, PR
// titles). It is only copied into fields with size limits and checked against strict patterns; it is
// never executed, and it is never treated as an instruction.

export const TRIGGERS = ['push', 'pull_request', 'pull_request_update', 'merge_develop', 'merge_main', 'manual', 'nightly', 'local'];
export const MODES = ['impacted', 'pull_request', 'integration', 'release', 'full'];
export const ZERO_SHA = '0000000000000000000000000000000000000000';

const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;

const sha = (value) => (typeof value === 'string' && SHA.test(value) ? value : null);
const branch = (value) => {
  const name = typeof value === 'string' ? value.replace(/^refs\/heads\//, '') : '';
  return BRANCH.test(name) && !name.includes('..') ? name : null;
};
const text = (value, max) => (typeof value === 'string' ? value.replace(/\0/g, '').slice(0, max) : '');
const positiveInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The default scope of each trigger (see docs/QA_AGENT.md, "CI/CD pipeline"). */
export function modeForTrigger(trigger) {
  return {
    push: 'impacted',
    pull_request: 'pull_request',
    pull_request_update: 'pull_request',
    merge_develop: 'integration',
    merge_main: 'release',
    manual: 'full',
    nightly: 'full',
    local: 'impacted',
  }[trigger];
}

/**
 * @param {{ eventName: string, event: object, env: Record<string, string|undefined>,
 *           developBranches?: string[], mainBranches?: string[] }} input
 * @returns {{ skip?: string, request?: object }} skip = why this event starts no pipeline
 */
export function pipelineRequestFromGithub({ eventName, event = {}, env = {}, developBranches = ['develop', 'development', 'dev'], mainBranches }) {
  const repository = REPOSITORY.test(env.GITHUB_REPOSITORY || '') ? env.GITHUB_REPOSITORY : null;
  const defaultBranch = branch(event.repository?.default_branch) || 'main';
  const mains = mainBranches?.length ? mainBranches : [defaultBranch];
  const ci = {
    provider: 'github',
    repository,
    workflowRunId: positiveInt(env.GITHUB_RUN_ID),
    runAttempt: positiveInt(env.GITHUB_RUN_ATTEMPT) || 1,
    runNumber: positiveInt(env.GITHUB_RUN_NUMBER),
    runUrl: repository && positiveInt(env.GITHUB_RUN_ID) ? `${(env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '')}/${repository}/actions/runs/${env.GITHUB_RUN_ID}` : null,
    actor: text(env.GITHUB_ACTOR, 100),
  };
  const base = { eventName, defaultBranch, ci };

  if (eventName === 'pull_request') {
    const pr = event.pull_request || {};
    if (event.action === 'closed') return { skip: 'Pull request closed: the merge is tested by the push to its target branch.' };
    if (pr.draft && event.action !== 'ready_for_review') return { skip: 'Draft pull request: tests run when it is marked ready for review.' };
    const head = sha(pr.head?.sha);
    if (!head) return { skip: 'The pull request event has no head commit.' };
    const trigger = event.action === 'synchronize' ? 'pull_request_update' : 'pull_request';
    return {
      request: {
        ...base,
        trigger,
        mode: modeForTrigger(trigger),
        branch: branch(pr.head?.ref),
        targetBranch: branch(pr.base?.ref),
        headSha: head,
        baseSha: sha(pr.base?.sha),
        compare: 'merge_base',
        pullRequest: { number: positiveInt(pr.number), title: text(pr.title, 300), url: text(pr.html_url, 300), fork: Boolean(pr.head?.repo && pr.base?.repo && pr.head.repo.full_name !== pr.base.repo.full_name) },
        commit: { message: '', author: text(pr.user?.login, 100) },
        forced: false,
      },
    };
  }

  if (eventName === 'push') {
    if (event.deleted) return { skip: 'Branch deleted: nothing to test.' };
    const ref = typeof event.ref === 'string' ? event.ref : env.GITHUB_REF || '';
    if (!ref.startsWith('refs/heads/')) return { skip: `Not a branch push (${text(ref, 100) || 'unknown ref'}): tags are not tested.` };
    const name = branch(ref);
    const head = sha(event.after) || sha(env.GITHUB_SHA);
    if (!head) return { skip: 'The push event has no head commit.' };
    const before = sha(event.before);
    let trigger = 'push';
    if (name && mains.includes(name)) trigger = 'merge_main';
    else if (name && developBranches.includes(name)) trigger = 'merge_develop';
    const created = Boolean(event.created) || before === ZERO_SHA || !before;
    return {
      request: {
        ...base,
        trigger,
        mode: modeForTrigger(trigger),
        branch: name,
        targetBranch: null,
        headSha: head,
        // A new branch has no previous revision: compare with the default branch instead.
        baseSha: created ? null : before,
        compare: created ? 'default_branch' : 'previous_push',
        pullRequest: null,
        commit: { message: text(event.head_commit?.message, 4000), author: text(event.head_commit?.author?.username || event.head_commit?.author?.name, 100) },
        forced: Boolean(event.forced),
      },
    };
  }

  if (eventName === 'schedule' || eventName === 'workflow_dispatch') {
    const head = sha(env.GITHUB_SHA);
    if (!head) return { skip: 'GITHUB_SHA is missing.' };
    const trigger = eventName === 'schedule' ? 'nightly' : 'manual';
    const requested = text(event.inputs?.scope, 20);
    return {
      request: {
        ...base,
        trigger,
        mode: trigger === 'manual' && MODES.includes(requested) ? requested : 'full',
        branch: branch(env.GITHUB_REF_NAME) || branch(env.GITHUB_REF),
        targetBranch: null,
        headSha: head,
        baseSha: null,
        compare: 'default_branch',
        pullRequest: null,
        commit: { message: '', author: ci.actor },
        forced: false,
      },
    };
  }

  return { skip: `Event "${text(eventName, 50)}" does not start the QA Agent.` };
}
