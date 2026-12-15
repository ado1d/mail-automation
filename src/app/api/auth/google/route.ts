import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { connection, NextResponse, type NextRequest } from "next/server";
import { buildAuthUrl } from "@/lib/auth/google";
import { getContainer } from "@/lib/container";

const STATE_COOKIE = "gmail_oauth_state";

/** Starts the Google consent flow. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  // Route handlers are prerendered by default; this one needs request time.
  await connection();
  const { config } = getContainer();

  if (!config.google.configured) {
    return NextResponse.redirect(
      new URL("/settings?error=google_not_configured", request.nextUrl.origin),
    );
  }

  const state = randomBytes(24).toString("base64url");

  const cookieStore = await cookies();
  cookieStore.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });

  return NextResponse.redirect(
    buildAuthUrl({
      clientId: config.google.clientId,
      clientSecret: config.google.clientSecret,
      redirectUri: config.google.redirectUri,
      state,
    }),
  );
}
