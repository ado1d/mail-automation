import { test, expect } from '@playwright/test';

/**
 * The send route is the one endpoint that can put mail in an inbox, so these
 * tests only exercise the paths that stop before any provider call: validation
 * failures and a policy block. A draft verdict would create a real Gmail draft,
 * which a test must not do to the operator's account.
 */
test.describe('Feature: Send API', () => {
  test('should reject missing required fields with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', { data: {} });

    // Assert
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

    const body = await response.json();
    expect(body.issues.join(' ')).toMatch(/not a valid address/i);
  });

  test('should reject a blank subject with 422', async ({ request }) => {
    // Act
    const response = await request.post('/api/messages/send', {
      data: {
        to: ['someone@example.com'],
        subject: '   ',
        body: 'Test body',
        confirmed: true,
      },
    });

    // Assert
    expect(response.status()).toBe(422);
  });

  test('should block a message with more recipients than the limit', async ({ request }) => {
    // Arrange - 21 addresses is over the shipped MAIL_MAX_RECIPIENTS of 20
    const to = Array.from({ length: 21 }, (_, index) => `person${index}@example.com`);

    // Act
    const response = await request.post('/api/messages/send', {
      data: {
        to,
        subject: 'Too many people',
        body: 'This must not leave the machine.',
        confirmed: true,
      },
    });

    // Assert - a block is a successful call with a decision, not an error
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.decision).toBe('block');
    expect(body.gmailMessageId).toBeNull();
    expect(body.reasons.map((reason: { code: string }) => reason.code)).toContain(
      'too_many_recipients',
    );
  });
});
