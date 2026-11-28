// Atlassian OAuth 2.0 (3LO): authorization URL, code exchange, token refresh and
// the list of Jira sites the token can use.
// https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/
//
// Runs on the backend only: the client secret and the tokens never reach a browser.
import config from '../config/env.js';
import { parseEncryptionKey } from './tokenCrypto.js';
import { JiraError, jiraFetch } from './http.js';

/** Names of the settings still missing (never their values). */
export function missingJiraSettings() {
  const missing = [];
  if (!config.jira.clientId) missing.push('JIRA_CLIENT_ID');
  if (!config.jira.clientSecret) missing.push('JIRA_CLIENT_SECRET');
  if (!config.jira.redirectUri) missing.push('JIRA_REDIRECT_URI');
  if (!parseEncryptionKey(config.jira.tokenEncryptionKey)) missing.push('JIRA_TOKEN_ENCRYPTION_KEY');
  return missing;
}

export const isJiraConfigured = () => missingJiraSettings().length === 0;

/** The Atlassian consent page the browser is sent to. */
export function buildAuthorizeUrl(state) {
  const url = new URL(`${config.jira.authBaseUrl}/authorize`);
  url.search = new URLSearchParams({
    audience: 'api.atlassian.com',
    client_id: config.jira.clientId,
    scope: config.jira.scopes,
    redirect_uri: config.jira.redirectUri,
    state,
    response_type: 'code',
    prompt: 'consent',
  }).toString();
  return url.toString();
}

function readTokenResponse(body) {
  if (typeof body?.access_token !== 'string' || body.access_token === '') {
    throw new JiraError('invalid-response', 'Token endpoint answered without an access token');
  }
  const expiresIn = Number(body.expires_in);
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
    expiresAt: new Date(Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000),
    scopes: typeof body.scope === 'string' ? body.scope : '',
  };
}

async function tokenRequest(grant) {
  try {
    const { body } = await jiraFetch(`${config.jira.authBaseUrl}/oauth/token`, {
      method: 'POST',
      label: '/oauth/token',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.jira.clientId, client_secret: config.jira.clientSecret, ...grant }),
    });
    return readTokenResponse(body);
  } catch (error) {
    // invalid_grant: the code or refresh token is unknown, used, expired or revoked.
    // A 401 from the token endpoint means the client ID/secret were rejected.
    if (error instanceof JiraError && [400, 403].includes(error.status)) {
      throw new JiraError('invalid-grant', `Token request (${grant.grant_type}) rejected: HTTP ${error.status}`, { status: error.status });
    }
    if (error instanceof JiraError && error.status === 401) {
      throw new JiraError('client-rejected', 'Token request rejected the client ID/secret: HTTP 401', { status: 401 });
    }
    throw error;
  }
}

/** Exchanges the authorization code from the callback for tokens. */
export function exchangeCode(code) {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: config.jira.redirectUri });
}

/** Rotating refresh tokens: the answer contains a NEW refresh token that must replace the old one. */
export function refreshTokens(refreshToken) {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

/** Jira sites (cloud IDs) this token can use. Only https sites with a cloud ID are kept. */
export async function getAccessibleResources(accessToken) {
  const { body } = await jiraFetch(`${config.jira.apiBaseUrl}/oauth/token/accessible-resources`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!Array.isArray(body)) throw new JiraError('invalid-response', 'accessible-resources is not a list');
  return body
    .filter((site) => typeof site?.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(site.id))
    .filter((site) => typeof site.url === 'string' && /^https:\/\/[^\s/]+$/.test(site.url.replace(/\/+$/, '')))
    .filter((site) => !Array.isArray(site.scopes) || site.scopes.some((scope) => String(scope).includes('jira')))
    .map((site) => ({ cloudId: site.id, url: site.url.replace(/\/+$/, ''), name: String(site.name || '').slice(0, 255) }));
}
