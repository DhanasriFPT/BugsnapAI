// Page metadata of a capture: URL cleaning, title handling and missing information.
import { test, expect } from '@playwright/test';
import { buildPageInfo, MAX_URL_LENGTH, normalizeTitle, PageMetadataError, sanitizePageUrl } from '../../chrome-extension/shared/pageMetadata.js';

test.describe('sanitizePageUrl', () => {
  test('U-P01: ordinary URLs are kept exactly', () => {
    for (const url of ['https://shop.example.com/checkout', 'http://localhost:5500/js-error-page.html?step=2&lang=en#cart']) {
      expect(sanitizePageUrl(url)).toEqual({ url, redactedCount: 0, shortened: false });
    }
  });

  test('U-P02: secret parameters, fragments and URL logins are redacted', () => {
    const result = sanitizePageUrl('https://user:pw@app.example.com/cb?code=abc&state=1&Session_ID=s1#access_token=t1&token_type=bearer');
    expect(result.url).toBe('https://app.example.com/cb?code=REDACTED&state=1&Session_ID=REDACTED#access_token=REDACTED&token_type=bearer');
    expect(result.redactedCount).toBe(4);
    // Empty values are not counted; non-secret names that merely contain "token" are kept.
    expect(sanitizePageUrl('https://a.example/?token=&csrf_token_name=x').redactedCount).toBe(0);
  });

  test('U-P03: too-long URLs lose the fragment, then the query; otherwise refused', () => {
    const base = 'https://example.com/page';
    expect(sanitizePageUrl(`${base}#${'f'.repeat(3000)}`)).toEqual({ url: base, redactedCount: 0, shortened: true });
    expect(sanitizePageUrl(`${base}?q=${'x'.repeat(3000)}`)).toEqual({ url: base, redactedCount: 0, shortened: true });
    expect(sanitizePageUrl(`https://example.com/${'p'.repeat(MAX_URL_LENGTH)}`).url).toBe('');
  });

  test('U-P04: only http(s) URLs are accepted', () => {
    for (const url of ['chrome://settings', 'file:///C:/x.html', 'javascript:alert(1)', 'not a url', '', undefined]) {
      expect(sanitizePageUrl(url).url).toBe('');
    }
  });
});

test.describe('normalizeTitle', () => {
  test('U-P05: real titles are trimmed; Chrome\'s address placeholder is not a title', () => {
    expect(normalizeTitle('  Checkout \n  page ', 'https://a.example/')).toBe('Checkout page');
    expect(normalizeTitle('localhost:5500/no-title.html', 'http://localhost:5500/no-title.html')).toBe('');
    expect(normalizeTitle('http://localhost:5500/no-title.html', 'http://localhost:5500/no-title.html')).toBe('');
    expect(normalizeTitle('', 'https://a.example/')).toBe('');
    expect(normalizeTitle(undefined, undefined)).toBe('');
    expect(normalizeTitle('t'.repeat(600), 'https://a.example/')).toHaveLength(500);
  });
});

test.describe('buildPageInfo', () => {
  test('U-P06: builds page info and notes from a tab', () => {
    expect(buildPageInfo({ url: 'https://a.example/?token=x', title: 'A' })).toEqual({
      page: { url: 'https://a.example/?token=REDACTED', title: 'A' },
      notes: { urlRedactions: 1, urlShortened: false, titleMissing: false },
    });
    expect(buildPageInfo({ url: 'https://a.example/', title: '' }).notes.titleMissing).toBe(true);
  });

  test('U-P07: missing or unsupported addresses give a meaningful error', () => {
    expect(() => buildPageInfo({ title: 'No URL' })).toThrow(PageMetadataError);
    expect(() => buildPageInfo({ title: 'No URL' })).toThrow(/did not share the address/);
    expect(() => buildPageInfo({ url: 'chrome://version', title: 'x' })).toThrow(/Only websites/);
    expect(() => buildPageInfo(undefined)).toThrow(PageMetadataError);
  });
});
