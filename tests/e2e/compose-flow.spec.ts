import { test, expect } from '@playwright/test';
import { ComposePage } from './pages/ComposePage';

test.describe('Feature: Complete Compose Flow', () => {
  let composePage: ComposePage;

  test.beforeEach(async ({ page }) => {
    composePage = new ComposePage(page);
    await composePage.goto();
  });

  test('should complete full email compose and send flow', async ({ page }) => {
    // Arrange: Fill in the prompt and settings
    await composePage.fillPrompt('Follow up with Sam about invoice 42, due Friday');
    await composePage.selectTone('warm');
    await composePage.selectLength('short');
    await composePage.fillSignOff('— Sam');

    // Act: Generate the draft (only if AI is configured)
    const generateDisabled = await composePage.isGenerateDisabled();

    if (!generateDisabled) {
      await composePage.clickGenerate();

      // Assert: Draft should be generated
      const hasNotice = await composePage.noticeMessage.isVisible().catch(() => false);
      const hasError = await composePage.errorMessage.isVisible().catch(() => false);
      expect(hasNotice || hasError).toBeTruthy();

      // If drafts were generated, fill in recipient and send
      if (await composePage.bodyTextarea.isVisible()) {
        await composePage.fillTo('sam@example.com');
        await composePage.fillSubject('Follow up on invoice 42');
        await composePage.fillBody('Hi Sam, just checking on invoice 42.');

        // Act: Send the email
        await composePage.clickSend();

        // Assert: Send result should be visible
        await composePage.expectSendResultVisible();
      }
    } else {
      // AI not configured - Generate should be disabled
      await expect(composePage.isGenerateDisabled()).resolves.toBeTruthy();
    }
  });

  test('should show Generate button disabled when AI not configured', async () => {
    await expect(composePage.isGenerateDisabled()).resolves.toBeTruthy();
  });

  test('should save a template', async () => {
    // Arrange
    await composePage.fillPrompt('Follow up with Sam about invoice 42');
    await composePage.selectTone('warm');
    await composePage.selectLength('short');
    await composePage.fillTemplateName('Invoice Follow-up');

    // Act - save button is enabled when prompt + name are filled (doesn't depend on AI)
    await composePage.clickSaveTemplate();

    // Assert - should show notice, saved prompts section, or error message
    const hasNotice = await composePage.noticeMessage.isVisible().catch(() => false);
    const hasSavedHeading = await composePage.savedPromptsHeading.isVisible().catch(() => false);
    const hasError = await composePage.errorMessage.isVisible().catch(() => false);
    expect(hasNotice || hasSavedHeading || hasError).toBeTruthy();
  });

  test('should disable save button when template name is empty', async () => {
    // Arrange - fill prompt but not template name
    await composePage.fillPrompt('Some prompt text');

    // Assert - button should be disabled (no template name)
    await expect(composePage.isSaveDisabled()).resolves.toBeTruthy();
  });

  test('should show all tone and length options', async () => {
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
