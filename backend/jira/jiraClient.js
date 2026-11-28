// Calls the Jira Cloud REST API (v3) for the stored connection.
//
// Token handling:
//   - Tokens are decrypted only in memory, just before a request.
//   - An access token that expires within a minute is refreshed first.
//   - A 401 answer triggers ONE refresh and ONE retry (a 401 means Jira did not process it).
//   - Refreshes run under a row lock: Atlassian rotates refresh tokens, so two refreshes
//     with the same token at once could invalidate the connection.
//   - A refused refresh (invalid_grant) or a 401 after a fresh token means the
//     authorization expired or was revoked: the tokens are deleted and the user must reconnect.
import config from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import { toAppError } from '../db/errors.js';
import { jiraRepository } from '../repositories/index.js';
import { AppError } from '../utils/errors.js';
import { decryptSecret, encryptSecret, parseEncryptionKey, TokenDecryptError } from './tokenCrypto.js';
import { isJiraConfigured, refreshTokens } from './oauth.js';
import { JiraError, jiraFetch } from './http.js';

export const ACCESS_PURPOSE = 'jira-access-token';
export const REFRESH_PURPOSE = 'jira-refresh-token';
const EXPIRY_MARGIN_MS = 60_000;

export const notConfiguredError = () =>
  new AppError(503, 'Jira is not set up on this BugSnap AI server. See "Jira integration" in the README.', undefined, {
    code: 'JIRA_NOT_CONFIGURED',
  });

export const notConnectedError = () =>
  new AppError(409, 'Jira is not connected. Connect your Jira account in Settings.', undefined, { code: 'JIRA_NOT_CONNECTED' });

export const reauthError = () =>
  new AppError(409, 'The Jira authorization expired or was revoked. Reconnect Jira in Settings.', undefined, {
    code: 'JIRA_REAUTH_REQUIRED',
  });

function encryptionKey() {
  const key = parseEncryptionKey(config.jira.tokenEncryptionKey);
  if (!key || !isJiraConfigured()) throw notConfiguredError();
  return key;
}

export function encryptTokens({ accessToken, refreshToken }) {
  const key = encryptionKey();
  return {
    accessTokenEncrypted: encryptSecret(accessToken, key, ACCESS_PURPOSE),
    refreshTokenEncrypted: refreshToken ? encryptSecret(refreshToken, key, REFRESH_PURPOSE) : null,
  };
}

function decryptTokens(connection) {
  const key = encryptionKey();
  return {
    accessToken: decryptSecret(connection.accessTokenEncrypted, key, ACCESS_PURPOSE),
    refreshToken: connection.refreshTokenEncrypted ? decryptSecret(connection.refreshTokenEncrypted, key, REFRESH_PURPOSE) : null,
  };
}

const expiresSoon = (connection) => Date.parse(connection.accessTokenExpiresAt) - Date.now() < EXPIRY_MARGIN_MS;

async function loadActiveConnection() {
  encryptionKey(); // fail early when Jira is not configured
  const connection = await jiraRepository.getConnection();
  if (!connection) throw notConnectedError();
  if (connection.status !== 'active') throw reauthError();
  return connection;
}

async function revoke(reason, client) {
  console.error(`[BugSnap AI] Jira authorization is no longer valid (${reason}); the user must reconnect.`);
  await jiraRepository.markReauthRequired(reason, client);
}

// One refresh at a time inside this process; the row lock covers other processes.
let refreshInFlight = null;

/**
 * Refreshes the access token, unless another request already did.
 * @param {string} [failedAccessToken] - the token Jira just refused with 401 (forces a refresh)
 */
function refreshAccessToken(failedAccessToken) {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh(failedAccessToken).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function doRefresh(failedAccessToken) {
  let revokedReason = null;
  try {
    const result = await withTransaction(async (client) => {
      const connection = await jiraRepository.getConnectionForUpdate(client);
      if (!connection) throw notConnectedError();
      if (connection.status !== 'active') throw reauthError();

      let tokens;
      try {
        tokens = decryptTokens(connection);
      } catch (error) {
        if (!(error instanceof TokenDecryptError)) throw error;
        revokedReason = 'token-decrypt-failed';
        await revoke(revokedReason, client);
        return null;
      }

      // Someone else refreshed while we waited for the lock: use their token.
      const alreadyRefreshed = failedAccessToken ? tokens.accessToken !== failedAccessToken : !expiresSoon(connection);
      if (alreadyRefreshed) return { accessToken: tokens.accessToken, connection };

      if (!tokens.refreshToken) {
        revokedReason = 'no-refresh-token';
        await revoke(revokedReason, client);
        return null;
      }

      let fresh;
      try {
        fresh = await refreshTokens(tokens.refreshToken);
      } catch (error) {
        if (error instanceof JiraError && ['invalid-grant', 'client-rejected'].includes(error.kind)) {
          revokedReason = error.kind === 'invalid-grant' ? 'refresh-token-rejected' : 'client-rejected';
          await revoke(revokedReason, client);
          return null;
        }
        throw error;
      }

      const encrypted = encryptTokens({
        accessToken: fresh.accessToken,
        // Atlassian rotates refresh tokens; keep the old one only if no new one was sent.
        refreshToken: fresh.refreshToken || tokens.refreshToken,
      });
      await jiraRepository.updateTokens(client, { ...encrypted, accessTokenExpiresAt: fresh.expiresAt, scopes: fresh.scopes });
      return { accessToken: fresh.accessToken, connection: { ...connection, accessTokenExpiresAt: fresh.expiresAt.toISOString() } };
    });
    if (!result) throw reauthError();
    return result;
  } catch (error) {
    if (error instanceof AppError || error instanceof JiraError) throw error;
    throw toAppError(error);
  }
}

/** @returns {Promise<{ accessToken: string, connection: object }>} */
export async function getAccessToken() {
  const connection = await loadActiveConnection();
  if (expiresSoon(connection)) return refreshAccessToken();
  try {
    return { accessToken: decryptTokens(connection).accessToken, connection };
  } catch (error) {
    if (!(error instanceof TokenDecryptError)) throw error;
    await revoke('token-decrypt-failed');
    throw reauthError();
  }
}

/**
 * Calls the Jira REST API of the connected site.
 * @param {string} path - e.g. "/rest/api/3/myself"
 * @param {{ method?: string, query?: object, json?: any, formData?: FormData, headers?: object }} [options]
 * @returns {Promise<{ body: any, connection: object }>}
 * @throws {JiraError | AppError}
 */
export async function jiraApi(path, { method = 'GET', query, json, formData, headers = {} } = {}) {
  let { accessToken, connection } = await getAccessToken();

  const send = (token, conn) => {
    const url = new URL(`${config.jira.apiBaseUrl}/ex/jira/${encodeURIComponent(conn.cloudId)}${path}`);
    if (query) {
      for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
    }
    return jiraFetch(url.toString(), {
      method,
      label: path,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(json !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : formData,
    });
  };

  try {
    return { body: (await send(accessToken, connection)).body, connection };
  } catch (error) {
    if (!(error instanceof JiraError) || error.kind !== 'unauthorized') throw error;
  }

  // 401: the token expired early or was revoked. Refresh once and try again.
  ({ accessToken, connection } = await refreshAccessToken(accessToken));
  try {
    return { body: (await send(accessToken, connection)).body, connection };
  } catch (error) {
    if (error instanceof JiraError && error.kind === 'unauthorized') {
      await revoke('unauthorized-after-refresh');
      throw reauthError();
    }
    throw error;
  }
}
