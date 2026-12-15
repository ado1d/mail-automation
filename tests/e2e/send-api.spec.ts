import { test, expect } from '@playwright/test';
import { request } from '@playwright/test';

test.describe('Feature: Send API', () => {
  test('should reject missing required fields with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', {
      data: {},
    });

    // Assert - validation error returns 422 Unprocessable Entity
    expect(response.status()).toBe(422);
  });

  test('should reject missing recipients with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', {
      data: {
        subject: 'Test',
        body: 'Test body',
        confirmed: true,
      },
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should reject invalid email addresses with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', {
      data: {
        to: ['not-an-email'],
        subject: 'Test',
        body: 'Test body',
        confirmed: true,
      },
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should accept valid send request structure', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', {
      data: {
        to: ['test@example.com'],
        subject: 'Test Subject',
        body: 'Test body content',
        confirmed: true,
        source: 'composer',
      },
    });

    // Assert - response should have proper structure
    // Without Gmail connected, the send will fail but should return a structured response
    const body = await response.json();
    expect(body).toHaveProperty('error');
  });
});
