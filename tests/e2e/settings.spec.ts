import { test, expect } from '@playwright/test';
import { SettingsPage } from './pages/SettingsPage';

test.describe('Feature: Settings Page', () => {
  let settingsPage: SettingsPage;

  test.beforeEach(async ({ page }) => {
    settingsPage = new SettingsPage(page);
    await settingsPage.goto();
  });

  test('should load settings page with correct heading', async ({ page }) => {
    // Assert
    await settingsPage.expectPageLoaded();
    await expect(page).toHaveURL('/settings');
  });

  test('should show Google credentials not configured when no OAuth creds', async () => {
    // Without GOOGLE_CLIENT_ID/SECRET, the page shows the not-configured state
    await settingsPage.expectGoogleNotConfigured();
  });

  test('should have a back link to home', async ({ page }) => {
    await expect(settingsPage.backLink).toHaveAttribute('href', '/');
    await expect(settingsPage.backLink).toBeVisible();
  });

  test('should show Connect Gmail button when no account connected', async () => {
    await settingsPage.expectNoAccountConnected();
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== 'passed') {
      await page.screenshot({
        path: `test-results/${testInfo.title.replace(/\s+/g, '_')}.png`,
      });
    }
  });
});
