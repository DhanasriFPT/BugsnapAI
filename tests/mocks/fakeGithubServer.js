// A FAKE GitHub REST API for the QA Agent's CI/CD tests (tests/ci). No real GitHub, no real token.
// It implements only what BugSnap uses (backend/qa-agent/ci/githubApi.js):
//
//   GET   /repos/{owner}/{repo}/pulls?state=open&head=owner:branch     open pull requests of a branch
//   GET   /repos/{owner}/{repo}/issues/{n}/comments                    pull request comments
//   POST  /repos/{owner}/{repo}/issues/{n}/comments                    create a comment
//   PATCH /repos/{owner}/{repo}/issues/comments/{id}                   update a comment
//   GET   /repos/{owner}/{repo}/actions/workflows/{file}/runs          workflow runs (?branch=&status=)
//   GET   /repos/{owner}/{repo}/actions/runs/{id}/artifacts            artifacts of a run
//   GET   /repos/{owner}/{repo}/actions/artifacts/{id}/zip             302 to "signed storage"
//   GET   /storage/{id}.zip                                            the zip (served on 127.0.0.1, a
//                                                                      different host: the client must
//                                                                      NOT send the token there)
// Every API call must carry "Authorization: Bearer fake-github-token-for-tests" (else 401).
//
// Test controls:
//   POST /__reset                                  empty state
//   POST /__pulls      { branch, number, sha }     an open pull request
//   POST /__runs       { id, branch, attempt, artifact: { id, name, zipBase64 } | null }
//   GET  /__state                                  comments, requests (method, path, host, auth)
import http from 'node:http';

const PORT = Number(process.env.FAKE_GITHUB_PORT) || 5195;
export const FAKE_GITHUB_TOKEN = 'fake-github-token-for-tests';

const fresh = () => ({ pulls: [], comments: [], runs: [], requests: [], nextCommentId: 1 });
let state = fresh();

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 50 * 1024 * 1024) reject(new Error('too large'));
      else chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const body = ['POST', 'PATCH'].includes(req.method) ? await readBody(req) : {};

    if (url.pathname.startsWith('/__')) {
      if (req.method === 'POST' && url.pathname === '/__reset') {
        state = fresh();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/__pulls') {
        state.pulls.push({ number: body.number, branch: body.branch, sha: body.sha });
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/__runs') {
        state.runs.push({ id: body.id, branch: body.branch || 'main', attempt: body.attempt || 1, artifact: body.artifact || null });
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/__state') {
        return send(res, 200, { comments: state.comments, requests: state.requests, pulls: state.pulls, runs: state.runs.map((r) => ({ id: r.id, branch: r.branch })) });
      }
      return send(res, 404, { message: 'Unknown control' });
    }

    const auth = req.headers.authorization || '';
    state.requests.push({ method: req.method, path: `${url.pathname}${url.search}`, host: req.headers.host, auth: Boolean(auth) });
    state.requests = state.requests.slice(-500);

    // "Signed storage": no token needed (and none must be sent).
    const storage = /^\/storage\/(\d+)\.zip$/.exec(url.pathname);
    if (storage && req.method === 'GET') {
      const run = state.runs.find((r) => r.artifact && String(r.artifact.id) === storage[1]);
      if (!run) return send(res, 404, { message: 'Not Found' });
      const zip = Buffer.from(run.artifact.zipBase64, 'base64');
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length });
      return res.end(zip);
    }

    if (auth !== `Bearer ${FAKE_GITHUB_TOKEN}`) return send(res, 401, { message: 'Bad credentials' });
    const repo = /^\/repos\/([^/]+)\/([^/]+)(\/.*)$/.exec(url.pathname);
    if (!repo) return send(res, 404, { message: 'Not Found' });
    const rest = repo[3];
    let m;

    if (req.method === 'GET' && rest === '/pulls') {
      const head = url.searchParams.get('head') || '';
      const branch = head.split(':').slice(1).join(':');
      return send(res, 200, state.pulls.filter((p) => p.branch === branch).map((p) => ({ number: p.number, head: { ref: p.branch, sha: p.sha } })));
    }
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
      const number = Number(m[1]);
      if (req.method === 'GET') return send(res, 200, state.comments.filter((c) => c.number === number));
      if (req.method === 'POST') {
        if (typeof body.body !== 'string' || !body.body) return send(res, 422, { message: 'body is required' });
        const comment = { id: state.nextCommentId++, number, body: body.body, html_url: `https://github.example/pull/${number}#comment-${state.nextCommentId - 1}`, updates: 0 };
        state.comments.push(comment);
        return send(res, 201, comment);
      }
    }
    if ((m = /^\/issues\/comments\/(\d+)$/.exec(rest)) && req.method === 'PATCH') {
      const comment = state.comments.find((c) => c.id === Number(m[1]));
      if (!comment) return send(res, 404, { message: 'Not Found' });
      comment.body = body.body;
      comment.updates += 1;
      return send(res, 200, comment);
    }
    if ((m = /^\/actions\/workflows\/([^/]+)\/runs$/.exec(rest)) && req.method === 'GET') {
      const branch = url.searchParams.get('branch');
      const runs = state.runs.filter((r) => !branch || r.branch === branch).slice().reverse();
      return send(res, 200, { total_count: runs.length, workflow_runs: runs.map((r) => ({ id: r.id, run_attempt: r.attempt, head_branch: r.branch, status: 'completed' })) });
    }
    if ((m = /^\/actions\/runs\/(\d+)\/artifacts$/.exec(rest)) && req.method === 'GET') {
      const run = state.runs.find((r) => String(r.id) === m[1]);
      const artifacts = run?.artifact ? [{ id: run.artifact.id, name: run.artifact.name, expired: false }] : [];
      return send(res, 200, { total_count: artifacts.length, artifacts });
    }
    if ((m = /^\/actions\/artifacts\/(\d+)\/zip$/.exec(rest)) && req.method === 'GET') {
      if (!state.runs.some((r) => r.artifact && String(r.artifact.id) === m[1])) return send(res, 404, { message: 'Not Found' });
      return send(res, 302, undefined, { Location: `http://127.0.0.1:${PORT}/storage/${m[1]}.zip` });
    }
    return send(res, 404, { message: 'Not Found' });
  } catch (error) {
    send(res, 500, { message: error.message });
  }
});

server.listen(PORT, () => console.log(`[fake-github] listening on http://localhost:${PORT}`));
