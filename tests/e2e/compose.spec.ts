import { test, expect } from '@playwright/test';
import { ComposePage } from './pages/ComposePage';

test.describe('Feature: Composer Page', () => {
  let composePage: ComposePage;

  test.beforeEach(async ({ page }) => {
    composePage = new ComposePage(page);
    await composePage.goto();
  });

  test('should load composer page with all input fields visible', async ({ page }) => {
    // Assert
    await expect(composePage.heading).toBeVisible();
    await expect(page).toHaveURL('/compose');

    // Verify key elements are present
    await expect(composePage.promptTextarea).toBeVisible();
    await expect(composePage.toneSelect).toBeVisible();
    await expect(composePage.lengthSelect).toBeVisible();
    await expect(composePage.variationsSelect).toBeVisible();
    await expect(composePage.signOffInput).toBeVisible();
    await expect(composePage.generateButton).toBeVisible();
  });

  test('should show Generate button disabled when AI not configured', async () => {
    // Without OPENAI_API_KEY, the Generate button should be disabled
    await expect(composePage.isGenerateDisabled()).resolves.toBeTruthy();
  });

  test('should show Save button disabled when template name is empty', async () => {
    // Arrange - fill prompt but not template name
    await composePage.fillPrompt('Some prompt text');

    // Assert - save button should be disabled (no template name)
    await expect(composePage.isSaveDisabled()).resolves.toBeTruthy();
  });

  test('should show tone and length options', async () => {
    // Assert tone options
    await expect(composePage.toneSelect).toContainText('Neutral');
    await expect(composePage.toneSelect).toContainText('Warm');
    await expect(composePage.toneSelect).toContainText('Formal');
    await expect(composePage.toneSelect).toContainText('Direct');
    await expect(composePage.toneSelect).toContainText('Apologetic');

    // Assert length options
    await expect(composePage.lengthSelect).toContainText('Short');
    await expect(composePage.lengthSelect).toContainText('Medium');
    await expect(composePage.lengthSelect).toContainText('Detailed');
  });

  test('should navigate back to home from composer', async ({ page }) => {
    // Act
    await composePage.backLink.click();
    await page.waitForLoadState('networkidle');

    // Assert
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { name: 'Your inbox, on autopilot' })).toBeVisible();
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== 'passed') {
      await page.screenshot({
        path: `test-results/${testInfo.title.replace(/\s+/g, '_')}.png`,
      });
    }
  });
});
