// Suggested starting text for the four report fields, built ONLY from the captured
// evidence: the page title and URL, the capture time, browser/OS and the recorded
// JavaScript errors. Nothing is invented and nothing is read from the screenshot:
//   - Bug title       always (page title, plus the first error if there is one)
//   - Description     always (where/when it was captured, recorded errors, step 1)
//   - Actual result   only when JavaScript errors were recorded (that is what happened)
//   - Expected result only when JavaScript errors were recorded (the page should work
//                     without them); otherwise nothing in the evidence says what should
//                     have happened, so it stays empty for the tester.
// The tester reviews and edits everything before saving.
//
// Pure functions, unit-tested in tests/unit/suggestions.spec.js.

export const LIMITS = { title: 150, description: 5000, result: 2000 };
const MAX_ERRORS_LISTED = 5;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const firstLine = (text) => String(text ?? '').split('\n')[0].replace(/\s+/g, ' ').trim();
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "shop.example.com/checkout" for pages without a title. */
function shortAddress(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return url || 'the captured page';
  }
}

/**
 * @param {object} input
 * @param {{ url: string, title: string }} input.page
 * @param {string} input.capturedAtText - the capture time as shown to the user
 * @param {object | null} input.environment - browserName, browserVersion, os, osVersion
 * @param {{ status: string, items: Array<{ message: string }>, droppedCount?: number }} input.jsErrors
 * @param {boolean} input.includeErrors - the "Include JavaScript errors" checkbox
 * @returns {{ title: string, description: string, expectedResult: string, actualResult: string }}
 */
export function buildSuggestions({ page, capturedAtText, environment, jsErrors, includeErrors }) {
  const where = page.title || shortAddress(page.url);
  const errorsCollected = includeErrors && jsErrors?.status === 'collected';
  const errors = errorsCollected ? (jsErrors.items || []).filter((item) => firstLine(item.message)) : [];
  const firstError = errors.length ? clip(firstLine(errors[0].message), 100) : '';

  const env = environment || {};
  const browser = env.browserName && env.browserName !== 'Unknown browser' ? [env.browserName, env.browserVersion].filter(Boolean).join(' ') : '';
  const os = env.os && env.os !== 'Unknown' ? [env.os, env.osVersion].filter(Boolean).join(' ') : '';

  const title = clip(firstError ? `${firstError} on ${where}` : `Problem on ${where}`, LIMITS.title);

  const lines = [
    `Reported on ${page.title ? `"${page.title}" (${page.url})` : page.url}.`,
    `Captured ${capturedAtText}${browser ? ` in ${browser}` : ''}${os ? ` on ${os}` : ''}.`,
  ];
  if (errors.length) {
    lines.push('', `${plural(errors.length, 'JavaScript error')} ${errors.length === 1 ? 'was' : 'were'} recorded on the page:`);
    for (const item of errors.slice(0, MAX_ERRORS_LISTED)) lines.push(`- ${clip(firstLine(item.message), 200)}`);
    if (errors.length > MAX_ERRORS_LISTED) lines.push(`- …and ${errors.length - MAX_ERRORS_LISTED} more (see the JavaScript errors below)`);
  } else if (errorsCollected) {
    lines.push('', 'No JavaScript errors were recorded on the page.');
  }
  lines.push('', 'Steps to reproduce:', `1. Open ${page.url}`);

  return {
    title,
    description: clip(lines.join('\n'), LIMITS.description),
    expectedResult: errors.length ? 'The page works without JavaScript errors.' : '',
    actualResult: errors.length
      ? clip(
          errors.length === 1
            ? `The page reported a JavaScript error: ${firstError}`
            : `The page reported ${errors.length} JavaScript errors, starting with: ${firstError}`,
          LIMITS.result
        )
      : '',
  };
}
