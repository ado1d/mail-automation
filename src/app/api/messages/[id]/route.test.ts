import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/lib/errors";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const edit = vi.fn(async () => ({ id: "m1" }));

vi.mock("@/lib/container", () => ({
  getDraftsService: async () => ({ edit }),
}));

const { PATCH } = await import("./route");
const { resetRateLimitsForTests } = await import("@/lib/api/rate-limit");

const call = (body: string, id = "m1") =>
  PATCH(
    new Request(`http://localhost/api/messages/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body,
    }),
    { params: Promise.resolve({ id }) },
  );

beforeEach(() => {
  edit.mockReset();
  edit.mockResolvedValue({ id: "m1" });
  resetRateLimitsForTests();
});

describe("PATCH /api/messages/:id", () => {
  it("rejects an empty patch instead of writing a no-op audit", async () => {
    const response = await call("{}");

    expect(response.status).toBe(422);
    expect(edit).not.toHaveBeenCalled();
  });

  it("maps a service validation error to 422", async () => {
    edit.mockRejectedValueOnce(new HttpError(422, "a subject is required"));

    const response = await call(JSON.stringify({ subject: "" }));

    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("a subject is required");
  });

  it("applies a partial edit", async () => {
    const response = await call(JSON.stringify({ body: "Updated body" }));

    expect(response.status).toBe(200);
    expect(edit).toHaveBeenCalledWith("m1", { body: "Updated body" });
  });

  it("accepts a schema-valid multibyte body that is large in bytes", async () => {
    // 100k emoji = 200k UTF-16 units (the schema max) but ~400 KB of UTF-8,
    // which the old 256 KB read cap wrongly rejected.
    const response = await call(JSON.stringify({ body: "😀".repeat(100_000) }));

    expect(response.status).toBe(200);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it("rejects a raw body over the streamed ceiling even when the fields are valid", async () => {
    // Unknown keys are stripped by the schema, but the streamed body is large
    // before validation, so this must be a 413 rather than a silent accept.
    const response = await call(
      JSON.stringify({ body: "ok", padding: "x".repeat(1_200_000) }),
    );

    expect(response.status).toBe(413);
    expect(edit).not.toHaveBeenCalled();
  });

  it("rejects a subject that is too long", async () => {
    const response = await call(JSON.stringify({ subject: "x".repeat(301) }));

    expect(response.status).toBe(422);
    expect(edit).not.toHaveBeenCalled();
  });

  it("maps a state conflict to 409", async () => {
    edit.mockRejectedValue(new HttpError(409, "m1 is not awaiting review"));

    const response = await call(JSON.stringify({ body: "new" }));

    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("not awaiting review");
  });
});
