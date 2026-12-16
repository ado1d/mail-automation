import { test, expect } from '@playwright/test';
import { liveAiEnabled, readHealth } from './support/health';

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

    const body = await response.json();
    expect(body.error).toBeTruthy();
    expect(body.fields.prompt).toBeTruthy();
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

  test('should reject a prompt over the length limit', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      data: { prompt: 'x'.repeat(8_001) },
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should reject a body that is not JSON', async ({ request }) => {
    // Act
    const response = await request.post('/api/compose', {
      headers: { 'content-type': 'application/json' },
      data: 'not json',
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should return drafts, model and cost for a valid prompt', async ({ request }) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live draft');

    // Act
    const response = await request.post('/api/compose', {
      data: {
        prompt: 'Follow up about invoice 42 in one short paragraph.',
        tone: 'neutral',
        length: 'short',
        variations: 1,
      },
    });

    // Assert
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(Array.isArray(body.drafts)).toBe(true);
    expect(body.drafts.length).toBeGreaterThan(0);
    expect(body.drafts[0].subject).toBeTruthy();
    expect(body.drafts[0].body).toBeTruthy();
    expect(body.model).toBeTruthy();
    expect(body.totalCostMicros).toBeGreaterThan(0);
  });
});
