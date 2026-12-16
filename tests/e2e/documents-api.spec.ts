import { test, expect } from '@playwright/test';
import { liveAiEnabled, readHealth } from './support/health';
import { docxBytes, pdfBytes, zipWithoutDocumentBytes } from '../fixtures/documents';

/**
 * Every request carries its own client identity so the per-client upload
 * allowance (six a minute) never turns a test run into a 429.
 */
function identity(testTitle: string): Record<string, string> {
  return { 'x-forwarded-for': `e2e-api-${testTitle.replace(/[^a-z0-9]+/gi, '-')}` };
}

test.describe('Feature: Documents API', () => {
  test('should return the text of an uploaded text file', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/upload', {
      headers: identity(testInfo.title),
      multipart: {
        file: {
          name: 'note.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Send this to sam@acme.com please.'),
        },
      },
    });

    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body).toEqual({
      filename: 'note.txt',
      kind: 'text',
      text: 'Send this to sam@acme.com please.',
    });
  });

  test('should return the text of an uploaded PDF', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/upload', {
      headers: identity(testInfo.title),
      multipart: {
        file: {
          name: 'invoice.pdf',
          mimeType: 'application/pdf',
          buffer: pdfBytes('Invoice 42'),
        },
      },
    });

    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.kind).toBe('pdf');
    expect(body.text).toContain('Invoice 42');
  });

  test('should return the text of an uploaded Word document', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/upload', {
      headers: identity(testInfo.title),
      multipart: {
        file: {
          name: 'invoice.docx',
          mimeType:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          buffer: docxBytes('Invoice 42 is due Friday.'),
        },
      },
    });

    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.kind).toBe('docx');
    expect(body.text).toContain('Invoice 42 is due Friday.');
  });

  test('should answer 400 when no file is attached', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/upload', {
      headers: identity(testInfo.title),
      multipart: { field: 'nothing' },
    });

    expect(response.status()).toBe(400);
    expect((await response.json()).error).toMatch(/attach a file/i);
  });

  test('should answer 422 for a file it cannot read', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/upload', {
      headers: identity(testInfo.title),
      multipart: {
        file: {
          name: 'archive.zip',
          mimeType: 'application/zip',
          buffer: zipWithoutDocumentBytes(),
        },
      },
    });

    expect(response.status()).toBe(422);
    expect((await response.json()).error).toMatch(/not supported/i);
  });

  test('should reject an extraction request with no text', async ({ request }, testInfo) => {
    const response = await request.post('/api/documents/extract', {
      headers: identity(testInfo.title),
      data: { filename: 'note.txt' },
    });

    expect(response.status()).toBe(422);

    const body = await response.json();
    expect(body.fields.text).toBeTruthy();
  });

  test('should name the recipient in a live extraction', async ({ request }, testInfo) => {
    const health = await readHealth(request);
    test.skip(!health.aiConfigured, 'OPENAI_API_KEY is not configured');
    test.skip(!liveAiEnabled(), 'set E2E_LIVE_AI=1 to spend tokens on a live read');

    const response = await request.post('/api/documents/extract', {
      headers: identity(testInfo.title),
      data: {
        text: 'Please send this invoice to sam@acme.com. Invoice 42 is due Friday.',
        filename: 'note.txt',
      },
    });

    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(
      body.extraction.recipients.map(
        (recipient: { email: string }) => recipient.email,
      ),
    ).toContain('sam@acme.com');
    expect(body.costMicros).toBeGreaterThan(0);
  });
});
