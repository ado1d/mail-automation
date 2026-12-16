import { test, expect } from '@playwright/test';
import { SettingsPage } from './pages/SettingsPage';
import { readHealth, type Health } from './support/health';

test.describe('Feature: Settings Page', () => {
  let settingsPage: SettingsPage;
  let health: Health;

  test.beforeEach(async ({ page, request }) => {
    health = await readHealth(request);
    settingsPage = new SettingsPage(page);
    await settingsPage.goto();
  });

  test('should load settings page with correct heading', async ({ page }) => {
    // Assert
    await settingsPage.expectPageLoaded();
    await expect(page).toHaveURL('/settings');
  });

  test('should show the Google configuration state the server reports', async () => {
    if (health.googleConfigured) {
      await expect(settingsPage.googleNotConfiguredSection).toHaveCount(0);
    } else {
      await expect(settingsPage.googleNotConfiguredSection).toBeVisible();
    }
  });

  test('should show the connected account, or the prompt to connect one', async () => {
    if (!health.googleConfigured) {
      await expect(settingsPage.googleNotConfiguredSection).toBeVisible();
      return;
    }

    if (health.accounts === 0) {
      await expect(settingsPage.noAccountSection).toBeVisible();
      await expect(settingsPage.connectGmailLink).toBeVisible();
      return;
    }

    await expect(settingsPage.connectedAccountSection).toBeVisible();
    await expect(settingsPage.reconnectLink).toBeVisible();
  });

  test('should have a back link to home', async () => {
    await expect(settingsPage.backLink).toHaveAttribute('href', '/');
    await expect(settingsPage.backLink).toBeVisible();
  });

  test('should show the auto-reply controls', async ({ page }) => {
    await expect(
      page.getByRole('heading', { name: /Auto-reply/i }),
    ).toBeVisible();
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== 'passed') {
      await page.screenshot({
        path: `test-results/${testInfo.title.replace(/\s+/g, '_')}.png`,
      });
    }
  });
});
