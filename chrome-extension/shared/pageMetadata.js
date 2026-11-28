// Prepares the original tab's metadata (URL and title) for a bug capture.
//
// Only the tab's URL and title are used: never page content, form values, cookies
// or storage. Before anything is stored, the URL is cleaned:
//   - "user:password@" logins are removed,
//   - values of parameters that usually hold secrets (token, password, session, …)
//     are replaced by REDACTED, in the query string and in "#key=value" fragments,
//   - URLs longer than the backend limit (2,048) lose their fragment, then their query.
// Nothing is invented: a page without a title is stored without a title.
//
// Pure functions (no Chrome APIs), unit-tested in tests/unit/pageMetadata.spec.js.

export const MAX_URL_LENGTH = 2048;
export const MAX_TITLE_LENGTH = 500;
export const REDACTED = 'REDACTED';

// Parameter names (case-insensitive, exact match) whose values are treated as secrets.
const SECRET_PARAMS = new Set([
  'password', 'passwd', 'pwd', 'pass', 'passcode', 'secret', 'client_secret',
  'token', 'access_token', 'refresh_token', 'id_token', 'auth', 'auth_token', 'authorization',
  'api_key', 'apikey', 'api-key', 'access_key', 'private_key', 'key',
  'session', 'sessionid', 'session_id', 'sid', 'jsessionid', 'phpsessid',
  'otp', 'jwt', 'code', 'signature', 'sig', 'x-amz-signature', 'x-amz-security-token', 'credential',
]);

const isSecretName = (name) => SECRET_PARAMS.has(String(name).toLowerCase());

/** Replaces secret values in a URLSearchParams; returns how many were replaced. */
function redactParams(params) {
  let count = 0;
  for (const [name, value] of [...params]) {
    if (isSecretName(name) && value !== '' && value !== REDACTED) {
      params.set(name, REDACTED);
      count += 1;
    }
  }
  return count;
}

/**
 * @param {string} rawUrl
 * @returns {{ url: string, redactedCount: number, shortened: boolean }}
 *   url is '' when the input is not a valid http(s) URL.
 */
export function sanitizePageUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl ?? ''));
  } catch {
    return { url: '', redactedCount: 0, shortened: false };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { url: '', redactedCount: 0, shortened: false };

  let redactedCount = 0;
  if (url.username || url.password) {
    url.username = '';
    url.password = '';
    redactedCount += 1;
  }

  const query = new URLSearchParams(url.search);
  const queryCount = redactParams(query);
  if (queryCount > 0) {
    url.search = query.toString();
    redactedCount += queryCount;
  }

  // OAuth "implicit" logins put tokens in the fragment: #access_token=…&state=…
  if (url.hash.includes('=')) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    const fragmentCount = redactParams(fragment);
    if (fragmentCount > 0) {
      url.hash = fragment.toString();
      redactedCount += fragmentCount;
    }
  }

  let shortened = false;
  if (url.href.length > MAX_URL_LENGTH && url.hash) {
    url.hash = '';
    shortened = true;
  }
  if (url.href.length > MAX_URL_LENGTH && url.search) {
    url.search = '';
    shortened = true;
  }
  if (url.href.length > MAX_URL_LENGTH) return { url: '', redactedCount, shortened: true };

  return { url: url.href, redactedCount, shortened };
}

/**
 * The page title as the page set it. Chrome shows the address as the tab title when a
 * page has no <title>; that is not a title, so it becomes ''.
 */
export function normalizeTitle(rawTitle, rawUrl) {
  const title = String(rawTitle ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return '';
  const url = String(rawUrl ?? '');
  const withoutScheme = url.replace(/^https?:\/\//, '');
  if (title === url || title === withoutScheme || title === withoutScheme.replace(/\/$/, '')) return '';
  return title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH - 1)}…` : title;
}

export class PageMetadataError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PageMetadataError';
  }
}

/**
 * Page information for a capture, from a chrome.tabs.Tab.
 * @returns {{ page: { url: string, title: string },
 *             notes: { urlRedactions: number, urlShortened: boolean, titleMissing: boolean } }}
 * @throws {PageMetadataError} when the tab has no usable http(s) address
 */
export function buildPageInfo(tab) {
  if (!tab?.url) {
    throw new PageMetadataError(
      'Chrome did not share the address of this page with BugSnap AI, so the capture would be incomplete. ' +
        'Click the BugSnap AI icon in the toolbar while on the page, then click Capture Bug again.'
    );
  }
  const { url, redactedCount, shortened } = sanitizePageUrl(tab.url);
  if (!url) {
    throw new PageMetadataError(
      shortened
        ? 'The address of this page is too long to store (over 2,048 characters, even without its query string).'
        : 'Only websites (http:// or https:// addresses) can be captured.'
    );
  }
  const title = normalizeTitle(tab.title, tab.url);
  return {
    page: { url, title },
    notes: { urlRedactions: redactedCount, urlShortened: shortened, titleMissing: title === '' },
  };
}
