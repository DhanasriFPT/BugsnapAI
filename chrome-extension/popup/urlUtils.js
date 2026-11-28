// Decides whether BugSnap AI is allowed to work on a page.
// Pure functions with no `chrome.*` calls, so they can be unit-tested in Node.

// Chrome blocks all extensions from the Web Store pages.
const WEB_STORE_PREFIXES = [
  'https://chromewebstore.google.com/',
  'https://chrome.google.com/webstore',
];

const BROWSER_INTERNAL_PROTOCOLS = [
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'chrome-untrusted:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
];

/**
 * @param {string | undefined} url - The tab URL (undefined when Chrome hides it).
 * @returns {{ restricted: boolean, reason: string }}
 */
export function getPageAccess(url) {
  if (!url) {
    return {
      restricted: true,
      // Chrome hides the URL of some protected pages (e.g. chrome:// pages) from extensions.
      reason:
        "BugSnap AI can't access this page. Browser system pages and some protected pages can't be captured.",
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { restricted: true, reason: 'This page has an invalid URL and cannot be captured.' };
  }

  if (BROWSER_INTERNAL_PROTOCOLS.includes(parsedUrl.protocol)) {
    return {
      restricted: true,
      reason: 'Browser system pages (such as chrome:// pages) cannot be captured.',
    };
  }

  if (WEB_STORE_PREFIXES.some((prefix) => url.startsWith(prefix))) {
    return {
      restricted: true,
      reason: 'Chrome does not allow extensions to capture the Chrome Web Store.',
    };
  }

  if (parsedUrl.protocol === 'file:') {
    return { restricted: true, reason: 'Local files are not supported yet. Open a website instead.' };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { restricted: true, reason: 'Only http:// and https:// websites can be captured.' };
  }

  return { restricted: false, reason: '' };
}
