import { test, expect } from '@playwright/test';
import { getPageAccess } from '../../chrome-extension/popup/urlUtils.js';

test.describe('getPageAccess (restricted page detection)', () => {
  const allowed = [
    'https://example.com/',
    'http://localhost:3000/login',
    'https://shop.example.com/cart?item=1#top',
  ];

  for (const url of allowed) {
    test(`allows ${url}`, () => {
      expect(getPageAccess(url)).toEqual({ restricted: false, reason: '' });
    });
  }

  const restricted = [
    ['chrome://extensions/', /Browser system pages/],
    ['chrome://newtab/', /Browser system pages/],
    ['chrome-extension://abc/popup.html', /Browser system pages/],
    ['edge://settings', /Browser system pages/],
    ['about:blank', /Browser system pages/],
    ['view-source:https://example.com', /Browser system pages/],
    ['devtools://devtools/bundled/inspector.html', /Browser system pages/],
    ['https://chromewebstore.google.com/detail/xyz', /Chrome Web Store/],
    ['https://chrome.google.com/webstore/category/extensions', /Chrome Web Store/],
    ['file:///C:/Users/test/page.html', /Local files/],
    ['ftp://example.com/file', /Only http/],
    ['data:text/html,<h1>Hi</h1>', /Only http/],
    [undefined, /can't access this page/],
    ['', /can't access this page/],
    ['not a url', /invalid URL/],
  ];

  for (const [url, reason] of restricted) {
    test(`restricts ${JSON.stringify(url)}`, () => {
      const access = getPageAccess(url);
      expect(access.restricted).toBe(true);
      expect(access.reason).toMatch(reason);
    });
  }
});
