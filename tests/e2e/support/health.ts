import type { APIRequestContext } from '@playwright/test';

/** The subset of `GET /api/health` the specs branch on. */
export interface Health {
  ok: boolean;
  accounts: number;
  googleConfigured: boolean;
  aiConfigured: boolean;
  killSwitch: boolean;
}

/**
 * Reads the server's own view of what is configured.
 *
 * The specs assert against the configuration the server reports instead of
 * assuming a blank install: a developer with Google and OpenAI keys set should
 * not have to delete their `.env.local` to get a green run.
 */
export async function readHealth(request: APIRequestContext): Promise<Health> {
  const response = await request.get('/api/health');

  if (!response.ok()) {
    throw new Error(`GET /api/health returned ${response.status()}`);
  }

  return (await response.json()) as Health;
}

/** Live model calls cost money and need a key, so they are opt-in. */
export function liveAiEnabled(): boolean {
  return process.env.E2E_LIVE_AI === '1';
}
