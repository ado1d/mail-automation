import { createLogger } from "../logging/logger";

/**
 * Rate limiting for the local API.
 *
 * The app binds to localhost and is meant for one person, so the threat model
 * is not an attacker flooding the endpoint — it is a runaway client, a
 * double-clicked button, or a loop that keeps calling itself. The limiter
 * exists to make those fail loudly instead of quietly sending mail.
 *
 * State is in-memory and per-process. That is enough for a single-user local
 * tool and avoids adding a table that would need migrations and cleanup.
 */

const logger = createLogger("rate-limit");

export interface RateLimitResult {
  allowed: boolean;
  /** Requests still available in the current window. */
  remaining: number;
  /** Epoch milliseconds when the window resets. */
  resetAt: number;
}

interface Window {
  /** Timestamps of the requests counted in this window. */
  hits: number[];
  resetAt: number;
}

const windows = new Map<string, Window>();

/** Keeps the map from growing without bound on a long-running process. */
const MAX_TRACKED_KEYS = 5_000;

function prune(now: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= now) windows.delete(key);
  }

  if (windows.size > MAX_TRACKED_KEYS) {
    // Drop the oldest window first; Map preserves insertion order.
    const oldest = windows.keys().next();
    if (!oldest.done) windows.delete(oldest.value);
  }
}

/**
 * Counts one hit against `key` and reports whether it is allowed.
 *
 * The window is sliding: hits older than `windowMs` do not count, so a client
 * that waits between bursts still gets a steady allowance rather than a
 * cliff-edge reset.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  if (limit <= 0) {
    return { allowed: true, remaining: Number.POSITIVE_INFINITY, resetAt: now };
  }

  prune(now);

  const window = windows.get(key) ?? { hits: [], resetAt: now + windowMs };

  // Drop hits that have slid out of the window.
  window.hits = window.hits.filter((hit) => hit > now - windowMs);
  window.resetAt = now + windowMs;

  if (window.hits.length >= limit) {
    windows.set(key, window);
    return {
      allowed: false,
      remaining: 0,
      resetAt: window.resetAt,
    };
  }

  window.hits.push(now);
  windows.set(key, window);

  return {
    allowed: true,
    remaining: limit - window.hits.length,
    resetAt: window.resetAt,
  };
}

/** The 429 response, with the standard headers a client needs to back off. */
export function rateLimitResponse(result: RateLimitResult): Response {
  const retryAfter = Math.max(
    1,
    Math.ceil((result.resetAt - Date.now()) / 1000),
  );

  logger.warn("rate limit hit", {
    retryAfterSeconds: retryAfter,
  });

  return Response.json(
    {
      error: `Too many requests. Try again in ${retryAfter} second${
        retryAfter === 1 ? "" : "s"
      }.`,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(result.resetAt),
      },
    },
  );
}

/**
 * Builds a limiter key for a request.
 *
 * The path is included so that `/api/compose` and `/api/messages/send` have
 * separate allowances — a slow send should not consume the composer's budget.
 */
export function requestKey(request: Request, scope: string): string {
  const url = new URL(request.url);
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() || "local";
  return `${scope}:${ip}:${url.pathname}`;
}

/** Test helper: forgets every window. */
export function resetRateLimitsForTests(): void {
  windows.clear();
}
