import config from '../config/env.js';
import * as connectionService from '../services/jiraConnectionService.js';
import * as issueService from '../services/jiraIssueService.js';
import { STATE_COOKIE, STATE_COOKIE_PATH, STATE_TTL_SECONDS } from '../services/jiraConnectionService.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

// HttpOnly: page scripts can't read it. SameSite=Lax: sent on the top-level redirect back
// from Atlassian, but not on cross-site sub-requests. Secure when the callback is https.
const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: config.jira.redirectUri.startsWith('https://'),
  path: STATE_COOKIE_PATH,
});

// GET /api/jira/status[?verify=true]
export async function getStatus(req, res) {
  noStore(res);
  res.json(req.query.verify === 'true' ? await connectionService.verifyConnection() : await connectionService.getStatus());
}

// GET /api/jira/oauth/connect[?returnTo=/captures/<id>/jira] — browser navigation, not fetch.
export async function connect(req, res) {
  noStore(res);
  try {
    const { authorizeUrl, state } = await connectionService.startConnect(req.query.returnTo);
    res.cookie(STATE_COOKIE, state, { ...cookieOptions(), maxAge: STATE_TTL_SECONDS * 1000 });
    res.redirect(302, authorizeUrl);
  } catch (error) {
    const reason = error.code === 'JIRA_NOT_CONFIGURED' ? 'not-configured' : 'connect-failed';
    if (reason !== 'not-configured') console.error(`[BugSnap AI] Could not start the Jira connection: ${error.logMessage || error.message}`);
    res.redirect(302, `${config.frontendUrl}/settings?jira=error&reason=${reason}`);
  }
}

// GET /api/jira/oauth/callback?code=…&state=… (Atlassian redirects the browser here)
export async function callback(req, res) {
  noStore(res);
  const redirectUrl = await connectionService.handleCallback({ query: req.query, cookieState: readCookie(req, STATE_COOKIE) });
  res.clearCookie(STATE_COOKIE, cookieOptions());
  res.redirect(302, redirectUrl);
}

// POST /api/jira/disconnect  { confirm: true }
export async function disconnect(req, res) {
  noStore(res);
  res.json(await connectionService.disconnect(req.body));
}

// GET /api/jira/projects[?query=&startAt=]
export async function listProjects(req, res) {
  noStore(res);
  res.json(await issueService.listProjects({ query: req.query.query, startAt: req.query.startAt }));
}

// GET /api/jira/projects/:projectKey/issue-types
export async function listIssueTypes(req, res) {
  noStore(res);
  res.json(await issueService.listIssueTypes(req.params.projectKey));
}

// GET /api/jira/projects/:projectKey/issue-types/:issueTypeId/fields
export async function getFieldMetadata(req, res) {
  noStore(res);
  res.json(await issueService.getFieldMetadata(req.params.projectKey, req.params.issueTypeId));
}

// GET /api/captures/:id/jira[?optional=true] — 204 instead of 404 when there is no report yet.
export async function getCaptureJira(req, res) {
  noStore(res);
  try {
    res.json(await issueService.getCaptureJira(req.params.id));
  } catch (error) {
    if (req.query.optional === 'true' && error.code === 'REPORT_NOT_FOUND') return res.status(204).end();
    throw error;
  }
}

// POST /api/captures/:id/jira
export async function submitIssue(req, res) {
  noStore(res);
  res.status(201).json(await issueService.submitIssue(req.params.id, req.body));
}
