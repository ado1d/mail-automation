import { Page, Locator, expect } from '@playwright/test';
import { waitForHydration } from '../support/hydration';

export class DocumentsPage {
  readonly page: Page;

  readonly heading: Locator;
  readonly backLink: Locator;

  // Upload stage
  readonly fileInput: Locator;
  readonly extractButton: Locator;
  readonly uploadSummary: Locator;
  readonly instructionInput: Locator;

  // Preview stage
  readonly confirmHeading: Locator;
  readonly confirmCheckbox: Locator;
  readonly sendButton: Locator;
  readonly startOverButton: Locator;
  readonly recipientRows: Locator;
  readonly recipientCheckboxes: Locator;
  readonly selectAllCheckbox: Locator;
  readonly selectAllButton: Locator;
  readonly selectNoneButton: Locator;
  readonly selectedCount: Locator;

  // Editing and attachments
  readonly refineInput: Locator;
  readonly refineButton: Locator;
  readonly attachmentInput: Locator;
  readonly attachmentItems: Locator;

  // Messages
  readonly errorNote: Locator;
  readonly noticeNote: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Document → bulk send' });
    this.backLink = page.locator('a[href="/"]');

    this.fileInput = page.locator('input[type="file"]');
    this.extractButton = page.getByRole('button', {
      name: 'Work out the recipients',
    });
    // "Read note.txt (42 characters)."
    this.uploadSummary = page.locator('p', { hasText: /\(\d+ characters\)/ });
    this.instructionInput = page.getByPlaceholder(
      /write to every company in the directory/i,
    );

    this.confirmHeading = page.getByRole('heading', {
      name: /Confirm before sending/,
    });
    this.confirmCheckbox = page.getByTestId('confirm-send');
    this.sendButton = page.getByRole('button', { name: /^Send \d+ email/ });
    this.startOverButton = page.getByRole('button', { name: 'Start over' });
    this.recipientRows = page.getByTestId('recipient-row');
    this.recipientCheckboxes = page.getByTestId('recipient-checkbox');
    this.selectAllCheckbox = page.getByTestId('select-all-recipients');
    this.selectAllButton = page.getByRole('button', { name: 'Select all' });
    this.selectNoneButton = page.getByRole('button', { name: 'Select none' });
    this.selectedCount = page.getByText(/\d+ of \d+ selected/);

    this.refineInput = page.getByPlaceholder(
      /make it shorter and mention the deadline/i,
    );
    this.refineButton = page.getByRole('button', {
      name: 'Rewrite with the assistant',
    });
    this.attachmentInput = page.getByTestId('attachment-input');
    this.attachmentItems = page.getByRole('button', { name: /^Remove / });

    this.errorNote = page.locator('p.bg-red-50');
    this.noticeNote = page.locator('p.bg-emerald-50');
  }

  async goto() {
    // Turbopack compiles on demand, so "networkidle" can outlast a slow first
    // compile. Wait for the target element instead: it is the real signal that
    // the page is interactive.
    await this.page.goto('/documents', { waitUntil: 'domcontentloaded' });
    await expect(this.heading).toBeVisible();
    // A file chosen before React hydrates never reaches the upload handler.
    await waitForHydration(this.page, 'input[type="file"]');
  }

  async upload(file: {
    name: string;
    mimeType: string;
    buffer: Buffer;
  }) {
    await this.fileInput.setInputFiles(file);
  }

  async expectUploadRead(filename: string) {
    await expect(this.uploadSummary).toContainText(filename);
    await expect(this.extractButton).toBeEnabled();
  }

  async expectError(pattern: RegExp) {
    await expect(this.errorNote).toBeVisible();
    await expect(this.errorNote).toContainText(pattern);
  }
}
