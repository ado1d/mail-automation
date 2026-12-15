import { test, expect } from '@playwright/test';
import { HomePage } from './pages/HomePage';

test.describe('Feature: Home Page', () => {
  let homePage: HomePage;

  test.beforeEach(async ({ page }) => {
    homePage = new HomePage(page);
    await homePage.goto();
  });

  test('should load home page with correct title and heading', async ({ page }) => {
    // Assert
    await homePage.expectPageLoaded();
    await expect(page).toHaveURL('/');
  });

  test('should display Gmail connection status', async () => {
    // The Gmail status element should be visible (connected or not connected)
    await expect(homePage.gmailStatus).toBeVisible();
  });

  test('should display kill switch or daily cap status', async () => {
    await expect(homePage.killSwitchStatus).toBeVisible();
  });

  test('should navigate to Settings page when clicking Settings card', async ({ page }) => {
    // Act
    await homePage.clickSettings();

    // Assert
    await expect(page).toHaveURL('/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  });

  test('should navigate to Composer page when clicking Composer card', async ({ page }) => {
    // Act
    await homePage.clickComposer();

    // Assert
    await expect(page).toHaveURL('/compose');
    await expect(page.getByRole('heading', { name: 'Composer' })).toBeVisible();
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== 'passed') {
      await page.screenshot({
        path: `test-results/${testInfo.title.replace(/\s+/g, '_')}.png`,
      });
    }
  });
});
