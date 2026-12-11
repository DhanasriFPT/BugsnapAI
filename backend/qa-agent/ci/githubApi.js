// A minimal GitHub REST client for the QA Agent's CI/CD integration (no extra dependency).
//
// Used by the CI command (scripts/qa-ci.js: PR comments, the previous run's results, push/PR
// de-duplication) and by the dashboard's "Sync from GitHub" (read-only: workflow runs and artifacts).
// The token is sent only to the configured GitHub API host and is never logged or returned.
// Transient failures (network errors, 5xx, 429/secondary rate limits) are retried with bounded backoff.
import { readZip } from './zipReader.js';

export const COMMENT_MARKER = '<!-- bugsnap-qa-agent-report -->';
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class GithubError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function createGithubClient({ token, repository, apiUrl = 'https://api.github.com', timeoutMs = 20_000, attempts = 3, fetchImpl = fetch }) {
  if (!REPOSITORY.test(repository || '')) throw new GithubError('The GitHub repository must look like "owner/name".');
  const base = apiUrl.replace(/\/+$/, '');
  const apiHost = new URL(base).host;

  async function request(path, { method = 'GET', body, raw = false } = {}) {
    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetchImpl(`${base}${path}`, {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'bugsnap-qa-agent',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: raw ? 'manual' : 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (raw && response.status >= 300 && response.status < 400) return response; // artifact download redirect
        if (response.status >= 500 || response.status === 429 || (response.status === 403 && response.headers.get('retry-after'))) {
          lastError = new GithubError(`GitHub answered ${response.status} for ${method} ${path}.`, response.status);
        } else if (!response.ok) {
          const detail = await response.json().catch(() => ({}));
          throw new GithubError(`GitHub answered ${response.status} for ${method} ${path}: ${String(detail.message || '').slice(0, 200)}`, response.status);
        } else {
          return raw ? response : response.status === 204 ? null : response.json();
        }
      } catch (error) {
        if (error instanceof GithubError && error.status && error.status < 500 && error.status !== 429) throw error;
        lastError = error instanceof GithubError ? error : new GithubError(`GitHub could not be reached: ${error.message}`);
      }
      if (attempt < attempts) await sleep(Math.min(8000, 1000 * 2 ** (attempt - 1)));
    }
    throw lastError;
  }

  /** Downloads an artifact zip. GitHub redirects to signed storage: the token is NOT sent there. */
  async function downloadArtifact(artifactId, { maxBytes = 200 * 1024 * 1024 } = {}) {
    const first = await request(`/repos/${repository}/actions/artifacts/${Number(artifactId)}/zip`, { raw: true });
    let response = first;
    if (first.status >= 300 && first.status < 400) {
      const location = first.headers.get('location');
      let target;
      try {
        target = new URL(location || '');
      } catch {
        throw new GithubError('GitHub returned an invalid artifact download address.');
      }
      // https only (plain http is accepted for a local test server).
      if (target.protocol !== 'https:' && !(target.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(target.hostname))) {
        throw new GithubError('GitHub returned an invalid artifact download address.');
      }
      // Same host as the API (GitHub Enterprise without separate storage): keep the token; elsewhere: never.
      response = await fetchImpl(location, { headers: target.host === apiHost && token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(timeoutMs * 3) });
    }
    if (!response.ok) throw new GithubError(`Artifact download failed (${response.status}).`, response.status);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > maxBytes) throw new GithubError(`The artifact is too large (${length} bytes).`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new GithubError('The artifact is too large.');
    return readZip(buffer);
  }

  return {
    repository,
    request,
    downloadArtifact,
    listWorkflowRuns: (workflow, query = '') => request(`/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=30${query}`),
    listRunArtifacts: (runId) => request(`/repos/${repository}/actions/runs/${Number(runId)}/artifacts?per_page=100`),
    openPullsForBranch: (owner, branch) => request(`/repos/${repository}/pulls?state=open&per_page=10&head=${encodeURIComponent(`${owner}:${branch}`)}`),
    /** Creates or updates the one QA Agent comment of a pull request (found by its hidden marker). */
    async upsertPullRequestComment(number, body) {
      const comments = await request(`/repos/${repository}/issues/${Number(number)}/comments?per_page=100`);
      const mine = (comments || []).find((comment) => typeof comment.body === 'string' && comment.body.includes(COMMENT_MARKER));
      const text = `${COMMENT_MARKER}\n${body}`.slice(0, 65_000);
      if (mine) return { updated: true, comment: await request(`/repos/${repository}/issues/comments/${Number(mine.id)}`, { method: 'PATCH', body: { body: text } }) };
      return { updated: false, comment: await request(`/repos/${repository}/issues/${Number(number)}/comments`, { method: 'POST', body: { body: text } }) };
    },
  };
}
