import { connection } from "next/server";
import { getContainer } from "@/lib/container";

/** Liveness probe for the local UI and for smoke tests after a deploy. */
export async function GET(): Promise<Response> {
  await connection();
  try {
    const { accounts, config } = getContainer();
    return Response.json({
      ok: true,
      accounts: accounts.list().length,
      googleConfigured: config.google.configured,
      killSwitch: config.killSwitch,
    });
  } catch (error) {
    console.error("health check failed:", error);
    return Response.json({ ok: false }, { status: 503 });
  }
}
