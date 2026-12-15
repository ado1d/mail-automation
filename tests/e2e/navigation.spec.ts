import { test, expect } from '@playwright/test';

test.describe('Feature: Cross-Page Navigation', () => {
  test('should navigate from home to settings and back', async ({ page }) => {
    // Arrange - start at home
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Act - go to settings
    await page.click('a[href="/settings"]');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/settings');

    // Act - go back to home
    await page.click('a[href="/"]');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'Your inbox, on autopilot' })).toBeVisible();
  });

  test('should navigate from home to composer and back', async ({ page }) => {
    // Arrange - start at home
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    // Act - go to composer
    await page.click('a[href="/compose"]');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/compose');
    await expect(page.getByRole('heading', { name: 'Composer' })).toBeVisible();

    // Act - go back to home using the "← Back" link
    await page.getByRole('link', { name: /Back/ }).click();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/');
  });

  test('should navigate from settings to composer via home', async ({ page }) => {
    // Arrange - start at settings
    await page.goto('/settings');
    await page.waitForLoadState('networkidle');

    // Act - go to home
    await page.click('a[href="/"]');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/');

    // Act - go to composer
    await page.click('a[href="/compose"]');
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/compose');
  });

  test('should have working back links on settings and composer pages', async ({ page }) => {
    // Test settings back link
    await page.goto('/settings');
    await page.waitForLoadState('networkidle');
    await page.getByRole('link', { name: /Back/ }).click();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/');

    // Test composer back link
    await page.click('a[href="/compose"]');
    await page.waitForLoadState('networkidle');
    await page.getByRole('link', { name: /Back/ }).click();
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL('/');
  });
});
