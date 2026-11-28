// Connecting, checking and disconnecting the Jira Cloud account (OAuth 2.0 3LO).
//
// Connect flow:
//   1. GET /api/jira/oauth/connect      → random state; its SHA-256 hash is stored (10 min,
//                                          single use) and the state itself is put in an
//                                          HttpOnly cookie; the browser goes to Atlassian.
//   2. The user approves on Atlassian's consent page.
//   3. GET /api/jira/oauth/callback     → the state must match BOTH the cookie and a stored,
//                                          unexpired hash (CSRF / login-injection protection);
//                                          the code is exchanged for tokens on the backend;
//                                          tokens are encrypted and stored.
//   4. The browser is sent back to the dashboard with ?jira=connected or ?jira=error&reason=….
//
// BugSnap AI has no user accounts, so there is one Jira connection per installation.
import crypto from 'node:crypto';
import config from '../config/env.js';
import { jiraRepository } from '../repositories/index.js';
import { AppError } from '../utils/errors.js';
import { buildAuthorizeUrl, exchangeCode, getAccessibleResources, isJiraConfigured, missingJiraSettings } from '../jira/oauth.js';
import { encryptTokens, getAccessToken, jiraApi } from '../jira/jiraClient.js';
import { JiraError, jiraFetch } from '../jira/http.js';
import { toJiraAppError } from '../jira/errors.js';
import { safeEqual, sha256Hex } from '../jira/tokenCrypto.js';
import { safeReturnTo } from '../validators/jiraValidator.js';

export const STATE_COOKIE = 'bugsnap_jira_oauth';
export const STATE_COOKIE_PATH = '/api/jira/oauth';
export const STATE_TTL_SECONDS = 600;

const SCOPE_LABELS = {
  'read:jira-work': 'Read projects and issues',
  'write:jira-work': 'Create issues and attachments',
  'read:jira-user': 'Read your Jira profile name',
  offline_access: 'Stay connected (refresh tokens)',
};

/** Only non-sensitive fields: no tokens, no email address, no account ID. */
export async function getStatus() {
  const missing = missingJiraSettings();
  if (missing.length > 0) return { configured: false, missingSettings: missing, status: 'not-configured', connected: false };

  const connection = await jiraRepository.getConnection();
  if (!connection) return { configured: true, status: 'disconnected', connected: false };

  return {
    configured: true,
    status: connection.status === 'active' ? 'connected' : 'reauth-required',
    connected: connection.status === 'active',
    site: { url: connection.siteUrl, name: connection.siteName },
    account: { displayName: connection.accountName },
    connectedAt: connection.connectedAt,
    permissions: connection.scopes
      .split(/\s+/)
      .filter((scope) => SCOPE_LABELS[scope])
      .map((scope) => ({ scope, label: SCOPE_LABELS[scope] })),
    ...(connection.status !== 'active' && { reason: connection.lastError }),
  };
}

/**
 * Starts "Connect Jira".
 * @returns {Promise<{ authorizeUrl: string, state: string }>}
 */
export async function startConnect(returnTo) {
  if (!isJiraConfigured()) throw new AppError(503, 'Jira is not set up on this server.', undefined, { code: 'JIRA_NOT_CONFIGURED' });
  const state = crypto.randomBytes(32).toString('base64url');
  await jiraRepository.saveOAuthState(sha256Hex(state), safeReturnTo(returnTo), STATE_TTL_SECONDS);
  return { authorizeUrl: buildAuthorizeUrl(state), state };
}

function dashboardUrl(path, params) {
  const url = new URL(`${config.frontendUrl}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

class CallbackError extends Error {
  constructor(reason, logMessage) {
    super(logMessage || reason);
    this.reason = reason;
  }
}

/** Chooses the Jira site: JIRA_SITE_URL if set, otherwise the first site. */
function chooseSite(sites) {
  if (sites.length === 0) throw new CallbackError('no-site', 'The token cannot access any Jira site');
  if (config.jira.siteUrl) {
    const site = sites.find((s) => s.url.toLowerCase() === config.jira.siteUrl.toLowerCase());
    if (!site) throw new CallbackError('site-not-authorized', 'JIRA_SITE_URL is not among the authorized sites');
    return site;
  }
  return sites[0];
}

/**
 * GET /api/jira/oauth/callback
 * @param {{ query: object, cookieState: string | undefined }} input
 * @returns {Promise<string>} the dashboard URL to redirect the browser to
 */
export async function handleCallback({ query, cookieState }) {
  let returnTo = '/settings';
  try {
    if (!isJiraConfigured()) throw new CallbackError('not-configured');

    // 1. CSRF: the state must match the cookie of THIS browser and a stored, unexpired attempt.
    const state = typeof query.state === 'string' ? query.state : '';
    if (!state || !cookieState || !safeEqual(state, cookieState)) {
      throw new CallbackError('state-invalid', 'OAuth state missing or does not match the browser cookie');
    }
    const stored = await jiraRepository.consumeOAuthState(sha256Hex(state));
    if (!stored) throw new CallbackError('state-invalid', 'OAuth state unknown, already used or expired');
    returnTo = stored.returnTo;

    // 2. The user may have pressed "Cancel" on Atlassian's consent page.
    if (query.error) throw new CallbackError(query.error === 'access_denied' ? 'access-denied' : 'authorization-failed', `Atlassian returned error=${String(query.error).slice(0, 40)}`);
    if (typeof query.code !== 'string' || query.code === '' || query.code.length > 2000) {
      throw new CallbackError('authorization-failed', 'Callback without an authorization code');
    }

    // 3. Exchange the code (backend only, with the client secret).
    const tokens = await exchangeCode(query.code);
    if (!tokens.refreshToken) console.warn('[BugSnap AI] Jira returned no refresh token; the connection will need reconnecting when the access token expires.');

    // 4. Which Jira site, and whose account (display name only is kept for the UI).
    const site = chooseSite(await getAccessibleResources(tokens.accessToken));
    const { body: me } = await jiraFetch(`${config.jira.apiBaseUrl}/ex/jira/${encodeURIComponent(site.cloudId)}/rest/api/3/myself`, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
      label: '/rest/api/3/myself',
    });
    if (typeof me?.accountId !== 'string' || me.accountId === '') throw new JiraError('invalid-response', '/myself without accountId');

    await jiraRepository.saveConnection({
      cloudId: site.cloudId,
      siteUrl: site.url,
      siteName: site.name,
      accountId: me.accountId.slice(0, 128),
      accountName: String(me.displayName || '').slice(0, 255),
      scopes: tokens.scopes.slice(0, 1000),
      ...encryptTokens(tokens),
      accessTokenExpiresAt: tokens.expiresAt,
    });
    console.log(`[BugSnap AI] Jira connected to ${site.url}.`);
    return dashboardUrl(returnTo, { jira: 'connected' });
  } catch (error) {
    let reason = 'connect-failed';
    if (error instanceof CallbackError) reason = error.reason;
    else if (error instanceof JiraError) reason = { 'invalid-grant': 'code-rejected', 'client-rejected': 'client-rejected' }[error.kind] || 'jira-unavailable';
    else if (error instanceof AppError && error.statusCode === 503) reason = 'storage-failed';
    console.error(`[BugSnap AI] Jira connection failed (${reason}): ${error.logMessage || error.message}`);
    return dashboardUrl(returnTo, { jira: 'error', reason });
  }
}

/** POST /api/jira/disconnect — deletes the stored tokens and connection. */
export async function disconnect(body) {
  if (body?.confirm !== true) {
    throw new AppError(400, 'Disconnecting must be confirmed explicitly ("confirm": true).', undefined, { code: 'JIRA_NOT_CONFIRMED' });
  }
  const existed = await jiraRepository.deleteConnection();
  if (existed) console.log('[BugSnap AI] Jira disconnected; stored tokens deleted.');
  return { ...(await getStatus()), disconnected: existed };
}

/** GET /api/jira/status?verify=true also checks the connection with a live call to Jira. */
export async function verifyConnection() {
  try {
    await getAccessToken();
    await jiraApi('/rest/api/3/myself');
  } catch (error) {
    throw toJiraAppError(error, 'Jira connection check');
  }
  return getStatus();
}
