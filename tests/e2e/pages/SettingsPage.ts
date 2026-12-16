import { Page, Locator, expect } from '@playwright/test';
import { waitForHydration } from '../support/hydration';

export class SettingsPage {
  readonly page: Page;

  readonly heading: Locator;
  readonly backLink: Locator;
  readonly connectGmailLink: Locator;
  readonly reconnectLink: Locator;
  readonly googleNotConfiguredSection: Locator;
  readonly noAccountSection: Locator;
  readonly connectedAccountSection: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.locator('h1');
    this.backLink = page.locator('a[href="/"]');
    this.connectGmailLink = page.locator('a[href="/api/auth/google"]');
    this.reconnectLink = page.locator('text=Reconnect or add another account');
    this.googleNotConfiguredSection = page.locator(
      'text=Google credentials not configured',
    );
    this.noAccountSection = page.locator('text=No account connected');
    // A connected account renders "<n> scopes · <status>".
    this.connectedAccountSection = page.locator('text=/scopes · /');
  }

  async goto() {
    // Turbopack compiles on demand, so "networkidle" can outlast a slow first
    // compile. Wait for the target element instead: it is the real signal that
    // the page is interactive.
    await this.page.goto('/settings', { waitUntil: 'domcontentloaded' });
    await this.expectPageLoaded();
    // The auto-reply switch is client-rendered; wait until it can be clicked.
    await waitForHydration(this.page, '[role="switch"]');
  }

  async expectPageLoaded() {
    await expect(this.heading).toContainText('Settings');
  }

  async expectGoogleNotConfigured() {
    await expect(this.googleNotConfiguredSection).toBeVisible();
  }

  async expectConnectedAccount() {
    await expect(this.connectedAccountSection).toBeVisible();
  }

  async clickConnectGmail() {
    await this.connectGmailLink.click();
  }
}
