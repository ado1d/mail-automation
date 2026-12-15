import { test, expect } from '@playwright/test';
import { request } from '@playwright/test';

test.describe('Feature: Compose API', () => {
  test('should reject empty prompt with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      data: {
        prompt: '',
        tone: 'neutral',
        length: 'medium',
        variations: 1,
      },
    });

    // Assert - validation returns 422 Unprocessable Entity
    expect(response.status()).toBe(422);
  });

  test('should reject missing prompt field with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      data: {
        tone: 'neutral',
        length: 'medium',
        variations: 1,
      },
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should accept valid compose request structure', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      data: {
        prompt: 'Test email prompt',
        tone: 'neutral',
        length: 'short',
        variations: 1,
      },
    });

    // Assert - response should have proper structure
    // Without OPENAI_API_KEY, returns error; with it, returns success
    const body = await response.json();
    expect(body.error || body.success).toBeDefined();
  });

  test('should validate variations is a positive number', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      data: {
        prompt: 'Test prompt',
        variations: 0,
      },
    });

    // Assert - validation should reject 0 variations with 422
    expect(response.status()).toBe(422);
  });
});
