import { test, expect } from '@playwright/test';

test.describe('Frontend dashboard shell', () => {
  test('M1-01: application loads', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const response = await page.goto('/');

    expect(response.ok()).toBe(true);
    await expect(page).toHaveTitle('BugSnap AI');
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  // Since Milestone 4 the app name lives in the header and the page heading is "Dashboard".
  test('M1-02: BugSnap AI name and dashboard heading are visible', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('banner').getByText('BugSnap AI')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(page.getByText('Capture a bug, generate its AI report, review and approve it, then export it.')).toBeVisible();
  });

  test('frontend reaches the backend health endpoint', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByTestId('backend-status')).toHaveText(/Backend online/);
  });

  test('unknown pages show a not-found message', async ({ page }) => {
    await page.goto('/this-page-does-not-exist');

    await expect(page.getByText('Page not found')).toBeVisible();
    await page.getByRole('link', { name: 'Go to dashboard' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
  });
});
