import { Page, Locator, expect } from '@playwright/test';

export class ComposePage {
  readonly page: Page;

  readonly heading: Locator;
  readonly backLink: Locator;

  // Prompt section
  readonly promptTextarea: Locator;
  readonly toneSelect: Locator;
  readonly lengthSelect: Locator;
  readonly variationsSelect: Locator;
    readonly signOffInput: Locator;
  readonly generateButton: Locator;

  // Saved prompts section
  readonly savedPromptsHeading: Locator;
  readonly templateNameInput: Locator;
  readonly saveTemplateButton: Locator;

  // Draft section
  readonly draftVersionButtons: Locator;
  readonly toInput: Locator;
  readonly ccInput: Locator;
  readonly subjectInput: Locator;
  readonly bodyTextarea: Locator;
  readonly refineInput: Locator;
  readonly refineButton: Locator;
    readonly sendButton: Locator;

  // Messages
  readonly errorMessage: Locator;
  readonly noticeMessage: Locator;

  // Send result
  readonly sendResultSection: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { name: 'Composer' });
    this.backLink = page.locator('a[href="/"]');
    this.promptTextarea = page.locator('#prompt');
    this.toneSelect = page.locator('#tone');
    this.lengthSelect = page.locator('#length');
    this.variationsSelect = page.locator('#variations');
    this.signOffInput = page.locator('#signOff');
    this.generateButton = page.getByRole('button', { name: 'Generate' });
    this.savedPromptsHeading = page.getByRole('heading', { name: 'Saved prompts' });
    this.templateNameInput = page.locator('#templateName');
    this.saveTemplateButton = page.getByRole('button', { name: 'Save current prompt' });
    this.draftVersionButtons = page.locator('button[role="tab"]');
    this.toInput = page.locator('#to');
    this.ccInput = page.locator('#cc');
    this.subjectInput = page.locator('#subject');
    this.bodyTextarea = page.locator('#body');
    this.refineInput = page.locator('#refine');
    this.refineButton = page.getByRole('button', { name: 'Revise' });
    this.sendButton = page.getByRole('button', { name: 'Send' });
    this.errorMessage = page.locator('.bg-red-50');
    // Notice message appears in a paragraph with border-neutral-200, distinct from section borders
    this.noticeMessage = page.locator('p.border-neutral-200');
    this.sendResultSection = page.locator('text=/Sent|Held as a draft|Blocked/');
  }

  async goto() {
    await this.page.goto('/compose');
    await this.page.waitForLoadState('networkidle');
  }

  async expectPageLoaded() {
    await expect(this.heading).toContainText('Composer');
    await expect(this.promptTextarea).toBeVisible();
    await expect(this.generateButton).toBeVisible();
  }

  async fillPrompt(text: string) {
    await this.promptTextarea.fill(text);
  }

  async selectTone(value: string) {
    await this.toneSelect.selectOption(value);
  }

  async selectLength(value: string) {
    await this.lengthSelect.selectOption(value);
  }

  async selectVariations(count: number) {
    await this.variationsSelect.selectOption(count.toString());
  }

  async fillSignOff(text: string) {
    await this.signOffInput.fill(text);
  }

  async clickGenerate() {
    // Generate button may be disabled if AI is not configured
    const isDisabled = await this.generateButton.isDisabled().catch(() => true);
    if (!isDisabled) {
      await this.generateButton.click();
    }
  }

  async clickSaveTemplate() {
    // Save button may be disabled if template name or prompt is empty
    const isDisabled = await this.saveTemplateButton.isDisabled().catch(() => true);
    if (!isDisabled) {
      await this.saveTemplateButton.click();
    }
  }

  async fillTemplateName(name: string) {
    await this.templateNameInput.fill(name);
  }

  async clickSend() {
    await this.sendButton.click();
  }

  async isGenerateDisabled() {
    return await this.generateButton.isDisabled();
  }

  async isSaveDisabled() {
    return await this.saveTemplateButton.isDisabled();
  }

  async fillTo(address: string) {
    await this.toInput.fill(address);
  }

  async fillSubject(subject: string) {
    await this.subjectInput.fill(subject);
  }

  async fillBody(body: string) {
    await this.bodyTextarea.fill(body);
  }

  async expectErrorVisible() {
    await expect(this.errorMessage).toBeVisible();
  }

  async expectNoticeVisible() {
    await expect(this.noticeMessage).toBeVisible();
  }

  async expectSendResultVisible() {
    await expect(this.sendResultSection).toBeVisible();
  }
}
