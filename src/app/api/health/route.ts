import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { createLogger } from "@/lib/logging/logger";

const logger = createLogger("health");

/** Liveness probe for the local UI and for smoke tests after a deploy. */
export async function GET(): Promise<Response> {
  await connection();
  try {
    const { accounts, config } = getContainer();
    return Response.json({
      ok: true,
      accounts: (await accounts.list()).length,
      googleConfigured: config.google.configured,
      // The UI and the smoke tests branch on whether drafting is possible, so
      // report it here rather than making every client probe an AI route.
      aiConfigured: config.ai.configured,
      killSwitch: config.killSwitch,
    });
  } catch (error) {
    logger.error("health check failed", {
      reason: error instanceof Error ? error.message : "unknown error",
      stack: error instanceof Error ? error.stack : undefined,
    });
    return Response.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "unknown error",
      },
      { status: 503 },
    );
  }
}
