import { test, expect } from '@playwright/test';
import { DocumentsPage } from './pages/DocumentsPage';
import { liveAiEnabled, readHealth } from './support/health';
import {
  docxBytes,
  pdfBytes,
  zipWithoutDocumentBytes,
} from '../fixtures/documents';

test.describe('Feature: Document upload and bulk send', () => {
  let documents: DocumentsPage;

  test.beforeEach(async ({ page }, testInfo) => {
    // The upload route allows six reads a minute per client. Give each test its
    // own client identity so a run, a retry, or a second run right after the
    // first cannot exhaust another test's budget.
    await page.context().setExtraHTTPHeaders({
      'x-forwarded-for': `e2e-${testInfo.project.name}-${testInfo.testId}`,
    });

    documents = new DocumentsPage(page);
    await documents.goto();
  });

  test('should load with an upload control and nothing that can send', async () => {
    await expect(documents.heading).toBeVisible();
    await expect(documents.fileInput).toBeVisible();
    await expect(documents.extractButton).toHaveCount(0);
    await expect(documents.sendButton).toHaveCount(0);
  });

  test('should read a plain-text file', async () => {
    await documents.upload({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Send this to sam@acme.com please. Invoice 42 is due.'),
    });

    await documents.expectUploadRead('note.txt');
    await expect(documents.noticeNote).toContainText('note.txt');
    await expect(documents.sendButton).toHaveCount(0);
  });

  test('should read a PDF', async () => {
    await documents.upload({
      name: 'invoice.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBytes('Invoice 42'),
    });

    await documents.expectUploadRead('invoice.pdf');
    await expect(documents.errorNote).toHaveCount(0);
  });

  test('should read a Word document', async () => {
    await documents.upload({
      name: 'invoice.docx',
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxBytes('Invoice 42 is due Friday.'),
    });

    await documents.expectUploadRead('invoice.docx');
    await expect(documents.errorNote).toHaveCount(0);
  });

  test('should explain why a file that is not a document is rejected', async () => {
    await documents.upload({
      name: 'archive.zip',
      mimeType: 'application/zip',
      buffer: zipWithoutDocumentBytes(),
    });

    await documents.expectError(/not supported/i);
    await expect(documents.extractButton).toHaveCount(0);
  });

  test('should show the recipient list and gate the send on confirmation', async ({
    request,
  }) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live read');

    // Arrange - a document that names two people
    await documents.upload({
      name: 'invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'Please send this invoice to sam@acme.com and priya@acme.com. It is due Friday.',
      ),
    });
    await documents.extractButton.click();

    // Assert - the operator sees exactly who will get what before anything moves
    await expect(documents.confirmHeading).toBeVisible({ timeout: 60_000 });
    await expect(documents.recipientRows).toHaveCount(2);
    await expect(documents.sendButton).toBeDisabled();

    // Act - the confirmation checkbox is the only way to enable the send
    await documents.confirmCheckbox.check();
    await expect(documents.sendButton).toBeEnabled();
  });

  test('should let the operator untick a recipient before sending', async ({
    request,
  }) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live read');

    await documents.upload({
      name: 'invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'Please send this invoice to sam@acme.com and priya@acme.com. It is due Friday.',
      ),
    });
    await documents.extractButton.click();

    await expect(documents.confirmHeading).toBeVisible({ timeout: 60_000 });
    await expect(documents.recipientCheckboxes).toHaveCount(2);
    await expect(documents.selectedCount).toHaveText('2 of 2 selected');
    await expect(documents.sendButton).toHaveText('Send 2 emails');

    // Act - untick one person
    await documents.recipientCheckboxes.first().uncheck();

    // Assert - the count and the button follow the selection
    await expect(documents.selectedCount).toHaveText('1 of 2 selected');
    await expect(documents.sendButton).toHaveText('Send 1 email');
    await expect(documents.recipientCheckboxes.nth(1)).toBeChecked();

    // Act - none selected
    await documents.selectNoneButton.click();

    // Assert - a confirmed batch with no recipients cannot be sent
    await documents.confirmCheckbox.check();
    await expect(documents.selectedCount).toHaveText('0 of 2 selected');
    await expect(documents.sendButton).toBeDisabled();

    // Act - and select all again
    await documents.selectAllButton.click();
    await expect(documents.selectedCount).toHaveText('2 of 2 selected');
    await expect(documents.sendButton).toBeEnabled();
  });

  test('should attach a file to every copy and let it be removed', async ({
    request,
  }) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live read');

    await documents.upload({
      name: 'invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Please send this invoice to sam@acme.com.'),
    });
    await documents.extractButton.click();
    await expect(documents.confirmHeading).toBeVisible({ timeout: 60_000 });

    await documents.attachmentInput.setInputFiles({
      name: 'resume.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 fake resume'),
    });

    await expect(documents.attachmentItems).toHaveCount(1);
    await expect(documents.attachmentItems.first()).toHaveAccessibleName(
      /resume\.pdf/,
    );

    await documents.attachmentItems.first().click();
    await expect(documents.attachmentItems).toHaveCount(0);
  });

  test('should rewrite the body with the assistant', async ({ request }) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live read');

    await documents.upload({
      name: 'invoice.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'Please send this invoice to sam@acme.com. It is due Friday. Keep it friendly.',
      ),
    });
    await documents.extractButton.click();
    await expect(documents.confirmHeading).toBeVisible({ timeout: 60_000 });

    const body = documents.page.getByLabel('Body');
    const original = await body.inputValue();

    await documents.refineInput.fill('Add that payment is due within 14 days.');
    await documents.refineButton.click();

    await expect(documents.noticeNote).toContainText(/Rewrote the message/i, {
      timeout: 90_000,
    });
    await expect(body).not.toHaveValue(original);
  });
});
