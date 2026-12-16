import { test, expect } from '@playwright/test';
import { ComposePage } from './pages/ComposePage';
import { liveAiEnabled, readHealth, type Health } from './support/health';

test.describe('Feature: Complete Compose Flow', () => {
  let composePage: ComposePage;
  let health: Health;

  test.beforeEach(async ({ page, request }) => {
    health = await readHealth(request);
    composePage = new ComposePage(page);
    await composePage.goto();
  });

  test('should accept a filled-in prompt and keep the send controls hidden until a draft exists', async () => {
    // Arrange: Fill in the prompt and settings
    await composePage.fillPrompt('Follow up with Sam about invoice 42, due Friday');
    await composePage.selectTone('warm');
    await composePage.selectLength('short');
    await composePage.fillSignOff('— Sam');

    // Assert: nothing that can send is on screen before a draft exists
    await expect(composePage.promptTextarea).toHaveValue(
      'Follow up with Sam about invoice 42, due Friday',
    );
    await expect(composePage.toneSelect).toHaveValue('warm');
    await expect(composePage.lengthSelect).toHaveValue('short');
    await expect(composePage.bodyTextarea).toHaveCount(0);
    await expect(composePage.sendButton).toHaveCount(0);
  });

  test('should save a template and show it in the picker', async ({ request }) => {
    const name = `E2E template ${Date.now()}`;

    try {
      // Arrange
      await composePage.fillPrompt('Follow up with Sam about invoice 42');
      await composePage.selectTone('warm');
      await composePage.selectLength('short');
      await composePage.fillTemplateName(name);

      // Act
      await composePage.clickSaveTemplate();

      // Assert - the saved template shows up as a button in the picker
      await expect(composePage.savedPromptsHeading).toBeVisible();
      await expect(
        composePage.page.getByRole('button', { name, exact: true }),
      ).toBeVisible();
    } finally {
      // Do not leave test data in the operator's database.
      const listed = await request.get('/api/prompts');
      const body = (await listed.json()) as { prompts: Array<{ id: string; name: string }> };

      for (const prompt of body.prompts) {
        if (prompt.name === name) {
          await request.delete(`/api/prompts/${prompt.id}`);
        }
      }
    }
  });

  test('should disable save button when template name is empty', async () => {
    // Arrange - fill prompt but not template name
    await composePage.fillPrompt('Some prompt text');

    // Assert - button should be disabled (no template name)
    await expect(composePage.isSaveDisabled()).resolves.toBeTruthy();
  });

  test('should generate three versions when the assistant is configured', async () => {
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live draft');

    // Arrange
    await composePage.fillPrompt(
      'Follow up with Sam about invoice 42, due Friday. Keep it short and friendly.',
    );
    await composePage.selectTone('warm');
    await composePage.selectLength('short');
    await composePage.selectVariations(3);

    // Act
    await composePage.clickGenerate();

    // Assert - a draft section with the version tabs appears
    await expect(composePage.bodyTextarea).toBeVisible({ timeout: 60_000 });
    await expect(composePage.draftVersionButtons).toHaveCount(3);
    await expect(composePage.sendButton).toBeVisible();
  });

  test('should hold a send to an address that is not allowlisted', async () => {
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live draft');
    test.skip(
      process.env.E2E_ALLOW_SEND !== '1',
      'sending is a real side effect; set E2E_ALLOW_SEND=1 to allow it',
    );

    // Arrange
    await composePage.fillPrompt('Say hello to the test inbox.');
    await composePage.clickGenerate();
    await expect(composePage.bodyTextarea).toBeVisible({ timeout: 60_000 });

    // Act - an address that is not on the allowlist must be held, not sent
    await composePage.fillTo('not-allowlisted@example.com');
    await composePage.fillSubject('E2E allowlist check');
    await composePage.clickSend();

    // Assert
    await expect(
      composePage.page.getByRole('heading', { name: 'Held as a draft' }),
    ).toBeVisible({ timeout: 30_000 });
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== 'passed') {
      await page.screenshot({
        path: `test-results/${testInfo.title.replace(/\s+/g, '_')}.png`,
      });
    }
  });
});
