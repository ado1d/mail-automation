import { test, expect } from '@playwright/test';

test.describe('Feature: API Health Endpoint', () => {
  test('should return healthy status', async ({ request }) => {
    // Act
    const response = await request.get('/api/health');

    // Assert
    expect(response.ok()).toBeTruthy();
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body).toHaveProperty('accounts');
    expect(body).toHaveProperty('googleConfigured');
    expect(body).toHaveProperty('aiConfigured');
    expect(body).toHaveProperty('killSwitch');
  });

  test('should return JSON content type', async ({ request }) => {
    // Act
    const response = await request.get('/api/health');

    // Assert
    expect(response.headers()['content-type']).toContain('application/json');
  });

  test('should report a configuration state that matches its own booleans', async ({
    request,
  }) => {
    // Act
    const response = await request.get('/api/health');
    const body = await response.json();

    // Assert - these are booleans, not strings or missing values
    expect(typeof body.googleConfigured).toBe('boolean');
    expect(typeof body.aiConfigured).toBe('boolean');
    expect(typeof body.killSwitch).toBe('boolean');
    expect(typeof body.accounts).toBe('number');
    expect(body.accounts).toBeGreaterThanOrEqual(0);
  });
});
