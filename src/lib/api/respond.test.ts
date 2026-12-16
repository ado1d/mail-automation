import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MailAuthError, MailProviderError } from "../mail/types";
import { handleRouteError } from "./respond";

async function body(response: Response) {
  return (await response.json()) as { error: string };
}

describe("handleRouteError", () => {
  it("returns 422 with the field detail for a validation error", async () => {
    const error = z.object({ to: z.string() }).safeParse({}).error;

    const response = handleRouteError(error, "test");

    expect(response.status).toBe(422);
    expect((await body(response)).error).toMatch(/not valid/i);
  });

  it("tells the operator to reconnect Gmail when the credentials are dead", async () => {
    const response = handleRouteError(new MailAuthError(), "sending failed");

    expect(response.status).toBe(503);
    expect((await body(response)).error).toMatch(/reconnect gmail/i);
  });

  it("passes a provider rejection through, because it is not a server fault", async () => {
    const response = handleRouteError(
      new MailProviderError("Gmail rejected the request (HTTP 502). The draft was kept."),
      "sending failed",
    );

    expect(response.status).toBe(502);
    expect((await body(response)).error).toMatch(/HTTP 502/);
  });

  it("keeps an unexpected error generic so nothing internal leaks", async () => {
    const response = handleRouteError(
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
      "sending failed",
    );

    expect(response.status).toBe(500);
    const payload = await body(response);
    expect(payload.error).not.toMatch(/ECONNREFUSED/);
    expect(payload.error).toMatch(/server log/i);
  });
});
