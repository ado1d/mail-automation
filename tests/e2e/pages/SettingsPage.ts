import { Page, Locator, expect } from '@playwright/test';

export class SettingsPage {
  readonly page: Page;

  readonly heading: Locator;
    readonly backLink: Locator;
  readonly connectGmailLink: Locator;
  readonly reconnectLink: Locator;
  readonly googleNotConfiguredSection: Locator;
  readonly noAccountSection: Locator;
  readonly connectedAccountsSection: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.locator('h1');
    this.backLink = page.locator('a[href="/"]');
    this.connectGmailLink = page.locator('a[href="/api/auth/google"]');
    this.reconnectLink = page.locator('text=Reconnect or add another account');
    this.googleNotConfiguredSection = page.locator('text=Google credentials not configured');
    this.noAccountSection = page.locator('text=No account connected');
    this.connectedAccountsSection = page.locator('text=/scopes · /');
  }

  async goto() {
    await this.page.goto('/settings');
    await this.page.waitForLoadState('networkidle');
  }

  async expectPageLoaded() {
    await expect(this.heading).toContainText('Settings');
  }

  async expectGoogleNotConfigured() {
    await expect(this.googleNotConfiguredSection).toBeVisible();
  }

  async expectNoAccountConnected() {
    // Either "No account connected" (Google configured, no account) or
    // "Google credentials not configured" (Google not configured)
    const googleNotConfigured = await this.googleNotConfiguredSection.isVisible().catch(() => false);
    const noAccount = await this.noAccountSection.isVisible().catch(() => false);
    expect(googleNotConfigured || noAccount).toBeTruthy();

    if (noAccount) {
      await expect(this.connectGmailLink).toBeVisible();
    }
  }

  async clickConnectGmail() {
    await this.connectGmailLink.click();
    await this.page.waitForLoadState('networkidle');
  }
}
