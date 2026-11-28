// Checks the popup and capture form against real public websites.
// These need internet access, so they are OPT-IN:
//   PowerShell:  $env:BUGSNAP_NETWORK_TESTS=1; npx playwright test real-sites
//   Git Bash:    BUGSNAP_NETWORK_TESTS=1 npx playwright test real-sites
import { test, expect } from './fixtures/extension.js';

const REAL_SITES = ['https://example.com/', 'https://www.google.com/', 'https://www.wikipedia.org/'];

test.describe('Popup on real websites', () => {
  test.skip(!process.env.BUGSNAP_NETWORK_TESTS, 'Set BUGSNAP_NETWORK_TESTS=1 to run network tests');

  for (const siteUrl of REAL_SITES) {
    test(`shows title and URL and opens the capture form for ${siteUrl}`, async ({ context, openPopup }) => {
      const site = await context.newPage();
      await site.goto(siteUrl, { waitUntil: 'load' });
      const popup = await openPopup(site);
      // Read these only now: sites can change their own URL after loading
      // (Google adds "?zx=…"), and the popup shows the URL at the moment it opens.
      const expectedTitle = await site.title();
      const expectedUrl = site.url();

      await expect(popup.locator('#page-title')).toHaveText(expectedTitle);
      await expect(popup.locator('#page-url')).toHaveText(expectedUrl);
      await expect(popup.locator('#restricted-notice')).toBeHidden();

      const [capturePage] = await Promise.all([
        context.waitForEvent('page'),
        popup.getByRole('button', { name: 'Capture Bug' }).click(),
      ]);
      await expect(capturePage.getByLabel('Website URL')).toHaveValue(expectedUrl);
      await expect(capturePage.locator('#screenshot-preview')).toHaveAttribute('src', /^data:image\//);

      console.log(`  ${siteUrl} → title "${expectedTitle}", url ${expectedUrl}`);
    });
  }
});
