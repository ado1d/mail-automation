import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { exchangeCode, fetchUserEmail } from "@/lib/auth/google";
import { getContainer } from "@/lib/container";
import { safeEqual } from "@/lib/security/crypto";
import { createLogger } from "@/lib/logging/logger";

const logger = createLogger("auth.google");
const STATE_COOKIE = "gmail_oauth_state";

function back(request: NextRequest, query: string): NextResponse {
  return NextResponse.redirect(new URL(`/settings?${query}`, request.url));
}

/** Google redirects here after consent. Verifies state, stores the account. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  const cookieStore = await cookies();
  const expectedState = cookieStore.get(STATE_COOKIE)?.value;
  cookieStore.delete(STATE_COOKIE);

  const oauthError = params.get("error");
  if (oauthError) {
    return back(request, `error=${encodeURIComponent(oauthError)}`);
  }

  const state = params.get("state") ?? "";
  if (!expectedState || !safeEqual(state, expectedState)) {
    return back(request, "error=state_mismatch");
  }

  const code = params.get("code");
  if (!code) return back(request, "error=missing_code");

  const { config, accounts, audit } = getContainer();

  try {
    const tokens = await exchangeCode({ ...config.google, code });
    const email = await fetchUserEmail(tokens.accessToken);

    const existing = await accounts.findByEmail(email);
    await accounts.upsert({
      id: existing?.id ?? randomUUID(),
      email,
      refreshToken: tokens.refreshToken,
      scopes: tokens.scopes.join(" "),
    });
    await audit.record({ actor: "user", action: "gmail.connected", detail: { email } });

    return back(request, "connected=1");
  } catch (error) {
    // Log the detail server-side; show only a coarse code in the URL.
    logger.error("Gmail connect failed", {
      reason: error instanceof Error ? error.message : "unknown error",
      stack: error instanceof Error ? error.stack : undefined,
    });
    await audit.record({
      actor: "user",
      action: "gmail.connect_failed",
      detail: { message: error instanceof Error ? error.message : "unknown" },
    });
    return back(request, "error=connect_failed");
  }
}
