import { Page, Locator, expect } from '@playwright/test';

export class HomePage {
  readonly page: Page;

  // Headings
  readonly title: Locator;
  readonly heading: Locator;

  // Status elements
  readonly gmailStatus: Locator;
  readonly killSwitchStatus: Locator;

  // Navigation cards (use link href for reliable targeting)
  readonly settingsCard: Locator;
  readonly composerCard: Locator;

  constructor(page: Page) {
    this.page = page;
    this.title = page.locator('title');
    this.heading = page.locator('h1');
    this.gmailStatus = page.locator('text=/Gmail:|Gmail not connected/');
    this.killSwitchStatus = page.locator('text=/Kill switch|Cap /');
    this.settingsCard = page.locator('a[href="/settings"]');
    this.composerCard = page.locator('a[href="/compose"]');
  }

  async goto() {
    await this.page.goto('/');
    await this.page.waitForLoadState('networkidle');
  }

  async expectPageLoaded() {
    await expect(this.page).toHaveTitle(/Mail Automation/);
    await expect(this.heading).toContainText('Your inbox, on autopilot');
  }

  async clickSettings() {
    await this.settingsCard.click();
    await this.page.waitForLoadState('networkidle');
  }

  async clickComposer() {
    await this.composerCard.click();
    await this.page.waitForLoadState('networkidle');
  }
}
