import { test, expect } from '@playwright/test';
import { request } from '@playwright/test';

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
    expect(body).toHaveProperty('killSwitch');
  });

  test('should return JSON content type', async ({ request }) => {
    // Act
    const response = await request.get('/api/health');

    // Assert
    expect(response.headers()['content-type']).toContain('application/json');
  });
});
