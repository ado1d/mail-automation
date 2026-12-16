import { test, expect, type Page } from '@playwright/test';

/**
 * A client-side route change only commits the URL once the server has
 * compiled and rendered the destination, so it can take longer than the
 * default assertion timeout on a cold dev server.
 */
async function goTo(page: Page, path: string) {
  await expect(page).toHaveURL(path, { timeout: 30_000 });
}

test.describe('Feature: Cross-Page Navigation', () => {
  test('should navigate from home to settings and back', async ({ page }) => {
    // Arrange - start at home
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Act - go to settings
    await page.getByRole('link', { name: /Settings/i }).click();
    await goTo(page, '/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    // Act - go back to home
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');
    await expect(
      page.getByRole('heading', { name: 'Your inbox, on autopilot' }),
    ).toBeVisible();
  });

  test('should navigate from home to composer and back', async ({ page }) => {
    // Arrange - start at home
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Act - go to composer
    await page.getByRole('link', { name: /Compose/i }).first().click();
    await goTo(page, '/compose');
    await expect(page.getByRole('heading', { name: 'Composer' })).toBeVisible();

    // Act - go back to home using the "← Back" link
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');
  });

  test('should navigate from settings to composer via home', async ({ page }) => {
    // Arrange - start at settings
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });

    // Act - go to home
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');

    // Act - go to composer
    await page.getByRole('link', { name: /Compose/i }).first().click();
    await goTo(page, '/compose');
  });

  test('should navigate from home to the documents page and back', async ({
    page,
  }) => {
    // Arrange - start at home
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    // Act - go to the document flow
    await page.getByRole('link', { name: /Bulk send/i }).click();
    await goTo(page, '/documents');

    // Assert
    await expect(
      page.getByRole('heading', { name: 'Document → bulk send' }),
    ).toBeVisible();

    // Act - back home
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');
  });

  test('should have working back links on settings and composer pages', async ({
    page,
  }) => {
    // Test settings back link
    await page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');

    // Test composer back link
    await page.getByRole('link', { name: /Compose/i }).first().click();
    await goTo(page, '/compose');
    await page.getByRole('link', { name: /Back/ }).click();
    await goTo(page, '/');
  });
});
